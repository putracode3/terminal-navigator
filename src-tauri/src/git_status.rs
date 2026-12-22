//! Detects a directory's current git branch for display in a terminal pane's
//! title (FR-17). Deliberately reads `.git/HEAD` directly instead of
//! shelling out to `git` or linking `libgit2` — the same pure-Rust,
//! no-C-library preference ADR-0004/0005 already made for storage/crypto,
//! and cheaper than spawning a process per pane.

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

/// Upper bound on how much of `.git` (the worktree pointer file) or `HEAD` is
/// ever read. Both hold one short line in a real repo; 4096 is git's own
/// `PATH_MAX`-scale ceiling for a ref path, so a legitimate value always fits
/// while a crafted endless/huge file can't exhaust memory (security audit
/// 2026-09-24, L8).
const MAX_GIT_FILE_BYTES: u64 = 4096;

/// Reads `path` as text only if it is a *regular file* (following symlinks,
/// so a link to a FIFO or `/dev/zero` is rejected too) and no larger than
/// `MAX_GIT_FILE_BYTES`. `None` for anything else — the caller treats that
/// as "no branch to show", never an error. Opening a FIFO for reading blocks
/// until a writer appears, which is exactly what the type check prevents.
fn read_small_regular_file(path: &Path) -> Option<String> {
    if !fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(MAX_GIT_FILE_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_GIT_FILE_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// Terminal-escape/control characters, zero-width characters and bidi controls
/// (RTL override etc.) have no business in a branch name shown in a pane title, and the name
/// comes from untrusted file content — drop them.
fn is_unsafe_display_char(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{200B}'..='\u{200F}' // zero-width space/joiners, LRM/RLM
                | '\u{2028}'..='\u{202E}' // line/paragraph separators, bidi embeddings/overrides
                | '\u{2060}'..='\u{2069}' // word joiner, invisible operators, bidi isolates
                | '\u{FEFF}' // zero-width no-break space / BOM
        )
}

fn sanitize_branch(name: &str) -> Option<String> {
    let cleaned: String = name.chars().filter(|c| !is_unsafe_display_char(*c)).collect();
    if cleaned.is_empty() { None } else { Some(cleaned) }
}

/// Walks `start` and its ancestors looking for a `.git` entry. A worktree
/// checkout or submodule has a `.git` *file* (`gitdir: <path>`) instead of a
/// directory, pointing at the real git dir elsewhere — both forms resolve to
/// the directory that actually contains `HEAD`.
fn find_git_dir(start: &Path) -> Option<PathBuf> {
    find_repository(start).map(|(_, git_dir)| git_dir)
}

/// What follows `prefix` in a one-line pointer file, read exactly as git does:
/// only trailing line breaks are dropped. Trimming anything else (a trailing
/// space, say) would name a different directory than the one git uses.
fn pointer_target<'a>(contents: &'a str, prefix: &str) -> Option<&'a str> {
    contents.trim_end_matches(['\n', '\r']).strip_prefix(prefix)
}

/// Like `find_git_dir`, but also returns the directory holding the `.git`
/// entry: `(top level, git dir)`.
fn find_repository(start: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut dir = start;
    loop {
        let candidate = dir.join(".git");
        if candidate.is_dir() {
            return Some((dir.to_path_buf(), candidate));
        }
        if candidate.is_file() {
            let contents = read_small_regular_file(&candidate)?;
            // `join` with an absolute path yields that path.
            return Some((dir.to_path_buf(), dir.join(pointer_target(&contents, "gitdir: ")?)));
        }
        dir = dir.parent()?;
    }
}

/// `path`'s current branch name, or a short commit hash when `HEAD` is
/// detached. `None` if `path` isn't inside a git repository, or `HEAD`
/// can't be read/parsed — never an error, since "no branch to show" is a
/// normal outcome for a plain (non-git) project.
pub fn current_branch(path: &Path) -> Option<String> {
    let git_dir = find_git_dir(path)?;
    let head = read_small_regular_file(&git_dir.join("HEAD"))?;
    let head = head.trim();

    if let Some(branch) = head.strip_prefix("ref: refs/heads/") {
        // A `ref:` line with nothing after it isn't a state real git ever
        // produces, but treat it as "no branch to show" rather than
        // rendering a dangling separator with an empty name after it.
        return sanitize_branch(branch);
    }
    // Detached HEAD: HEAD holds a raw commit hash directly. Anything else is
    // a HEAD format this parser doesn't recognize.
    if head.len() >= 7 && head.chars().all(|c| c.is_ascii_hexdigit()) {
        return Some(head[..7].to_string());
    }
    None
}

/// Upper bound on a single `git status` run. A healthy repo answers in tens
/// of milliseconds; this only matters for a huge or network-mounted tree, and
/// the caller treats a timeout as "unknown", never as clean or dirty.
const GIT_STATUS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// How long to wait for git to report its exit status once its stdout has
/// closed. It has normally exited by then; this only bounds a pathological
/// process so it can never stall the caller.
const GIT_EXIT_GRACE: std::time::Duration = std::time::Duration::from_secs(1);

/// Upper bound on a repo-local config file read by the pre-flight below. Real
/// ones are well under 4 KiB; anything this large is treated as "unknown"
/// rather than read in full.
const MAX_CONFIG_BYTES: u64 = 256 * 1024;

/// Whether config `text` holds settings that can make a plain `git status` run
/// an external program:
/// - `[filter …]`: clean/process commands, run whenever a tracked file's stat
///   data differs from the index (after a checkout, unzip, copy or edit);
/// - `[include]` / `[includeIf …]`: can pull in a file that defines one;
/// - `[lfs …]`: `lfs.extension.*` names commands that a globally installed Git
///   LFS filter runs;
/// - `partialClone…` / `promisor`: a missing object is then fetched on demand,
///   using a transport command (`uploadpack`, `core.sshCommand`, …) from the
///   same config.
///
/// Section names are case-insensitive, may follow another header on the same
/// line, and may be written `[filter "x"]` or `[filter.x]`, so *every* `[`
/// outside a comment line is looked at rather than imitating git's parser.
/// Deliberately conservative: a false positive only turns a project's status
/// into "unknown".
fn config_can_execute(text: &str) -> bool {
    text.lines().filter(|line| !line.trim_start().starts_with(['#', ';'])).any(|line| {
        let line = line.to_ascii_lowercase();
        line.contains("partialclone")
            || line.contains("promisor")
            || line.split('[').skip(1).any(|rest| {
                let name = rest.trim_start().split(|c: char| c.is_whitespace() || matches!(c, ']' | '"' | '.')).next();
                matches!(name, Some("filter" | "include" | "includeif" | "lfs"))
            })
    })
}

/// The directories that can hold this repository's *local* config: the git dir
/// itself, and — for a linked worktree, whose own git dir has no `config` —
/// the common dir named by its `commondir` file. `None` if that file exists but
/// can't be read here: git might still follow it.
fn local_config_dirs(git_dir: &Path) -> Option<Vec<PathBuf>> {
    let mut dirs = vec![git_dir.to_path_buf()];
    let pointer = git_dir.join("commondir");
    match fs::metadata(&pointer) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        _ => dirs.push(git_dir.join(pointer_target(&read_small_regular_file(&pointer)?, "")?)),
    }
    Some(dirs)
}

/// Whether `dir` itself is laid out like a git dir (a "bare" repository). git
/// falls back to that when `dir/.git` turns out not to be a real repository.
fn looks_like_bare_repository(dir: &Path) -> bool {
    ["HEAD", "objects", "refs"].iter().all(|name| fs::symlink_metadata(dir.join(name)).is_ok())
}

/// `true` when it is **not** safe to run `git status` here: the repository's own
/// config (which, unlike system/global config, is untrusted input) defines a
/// section that can execute a program, or could not be inspected. See ADR-0016
/// and the 2026-12-19 review (B1): `core.fsmonitor=false` on the command line
/// does not stop a `filter.<name>.clean` command, which was reproduced running
/// from a plain stat-dirty `git status`.
fn local_config_is_unsafe(git_dir: &Path) -> bool {
    let Some(dirs) = local_config_dirs(git_dir) else { return true };
    for dir in dirs {
        for name in ["config", "config.worktree"] {
            let path = dir.join(name);
            match fs::metadata(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return true,
                Ok(meta) if !meta.is_file() || meta.len() > MAX_CONFIG_BYTES => return true,
                Ok(_) => {}
            }
            let mut bytes = Vec::new();
            let read = File::open(&path).and_then(|f| f.take(MAX_CONFIG_BYTES + 1).read_to_end(&mut bytes));
            if read.is_err() || bytes.len() as u64 > MAX_CONFIG_BYTES {
                return true;
            }
            // Non-UTF-8 bytes: judge on a lossy view; the section names that
            // matter are ASCII, so nothing is hidden by the replacement.
            if config_can_execute(&String::from_utf8_lossy(&bytes)) {
                return true;
            }
        }
    }
    false
}

/// Kills and reaps `child` on a detached thread. A process stuck in
/// uninterruptible sleep (a hung network/FUSE mount) cannot be reaped until it
/// wakes, and waiting for it here would hang the caller with it.
fn reap_in_background(mut child: std::process::Child) {
    let _ = child.kill();
    std::thread::spawn(move || {
        let _ = child.wait();
    });
}

/// Whether `path` is inside a git work tree with **uncommitted changes to
/// tracked files** (modified, staged, deleted, renamed). `None` — not an
/// error — when it isn't a repository, `git` isn't installed, the repository
/// is owned by another user (git's own `safe.directory` refusal), its local
/// config could run a program (see below), a read failed, or the run timed
/// out: "unknown" must never be shown as "clean".
///
/// Untracked files are deliberately *not* counted (`--untracked-files=no`):
/// scanning them is the slow part of `git status` on trees with a big
/// un-ignored directory, and "has uncommitted work" is about tracked content.
///
/// Unlike `current_branch` this has to run `git` — the index cannot be
/// compared against the work tree without it. The repository is untrusted
/// input (any folder the user registered, probed without them opening it), so
/// the invocation is hardened in layers:
/// 1. **Pre-flight on the repo-local config** (`local_config_is_unsafe`): if it
///    holds anything `config_can_execute` lists, git is never run. This is
///    what closes `filter.<name>.clean`, which a plain `git status` executes
///    for any file whose stat data differs from the index.
/// 1b. **git is pinned to the repository that was checked** (audit M4). Left to
///    itself git does its own search and may settle on a different one: it
///    skips a `.git` that isn't a real repository and looks further up, and it
///    accepts a folder that is itself a bare repository. So the path is
///    resolved first, git starts at the top level found here, may not look
///    above it (`GIT_CEILING_DIRECTORIES`), and a top level that could pass
///    for a bare repository is refused. (`--git-dir` would pin it too, but
///    turns off git's own `safe.directory` ownership check.)
/// 2. `-c core.fsmonitor=false` — a repo's own config could otherwise name an
///    arbitrary program as its "file-system monitor"; a `-c` on the command
///    line outranks every config file.
/// 3. `--ignore-submodules=all` — `-c` reaches a submodule's git, but its
///    *own* config file is a separate untrusted file this pre-flight did not
///    read; not descending into submodules keeps it out of reach.
/// 4. `--no-optional-locks` / `GIT_OPTIONAL_LOCKS=0` — a read-only probe must
///    not take `index.lock` and fight the user's own `git` in a terminal.
/// 5. inherited `GIT_DIR`/`GIT_WORK_TREE`/… are removed so the answer is about
///    `path`, `GIT_NO_LAZY_FETCH=1` backs up the partial-clone check, and `GIT_TERMINAL_PROMPT=0` forbids prompting.
/// 6. arguments are an argv (no shell), `path` goes via `-C`, output is read
///    bounded (one byte decides), and the run is time-bounded.
///
/// Residual (ADR-0016): system/global config is trusted and not inspected.
pub fn is_dirty(path: &Path) -> Option<bool> {
    use std::io::Read as _;
    use std::process::{Command, Stdio};

    // Symlinks resolved, because git looks upwards from the real location.
    let path = fs::canonicalize(path).ok()?;
    let (top_level, git_dir) = find_repository(&path)?; // plain folder: skip the process spawn entirely
    if looks_like_bare_repository(&top_level) || local_config_is_unsafe(&git_dir) {
        return None;
    }
    // The variable is a `:`-separated list, so such a path can't be expressed.
    let ceiling = top_level.parent().unwrap_or(&top_level);
    if ceiling.as_os_str().as_encoded_bytes().contains(&b':') {
        return None;
    }
    let mut child = Command::new("git")
        .arg("-C")
        .arg(&top_level)
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "safe.bareRepository=explicit",
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "--untracked-files=no",
            "--ignore-submodules=all",
        ])
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_OBJECT_DIRECTORY")
        .env("GIT_CEILING_DIRECTORIES", ceiling)
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    // Read at most one byte on a helper thread: any output at all means
    // "dirty", and bounding the read keeps a pathological repo from filling
    // memory with a giant change list. The main thread owns the timeout. A read
    // *error* is unknown, never "no output" — that would report clean.
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut one = [0u8; 1];
        let mut limited = stdout.by_ref().take(1);
        let result = loop {
            match limited.read(&mut one) {
                Ok(n) => break Some(n > 0),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break None,
            }
        };
        let _ = tx.send(result);
    });
    let has_output = match rx.recv_timeout(GIT_STATUS_TIMEOUT) {
        Ok(Some(v)) => v,
        _ => {
            reap_in_background(child);
            return None;
        }
    };
    if has_output {
        // Dirty is already decided; stop git rather than let it finish listing.
        reap_in_background(child);
        return Some(true);
    }
    // No output: clean only if git exited successfully (a failure also prints
    // nothing on stdout). stdout is closed, so git has all but exited; bound
    // the wait rather than trust that.
    let deadline = std::time::Instant::now() + GIT_EXIT_GRACE;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return if status.success() { Some(false) } else { None },
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(10)),
            _ => {
                reap_in_background(child);
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn init_repo(dir: &Path) {
        fs::create_dir_all(dir.join(".git")).unwrap();
    }

    #[test]
    fn returns_none_outside_a_git_repo() {
        let tmp = tempdir().unwrap();
        assert_eq!(current_branch(tmp.path()), None);
    }

    #[test]
    fn reads_the_branch_name_from_head() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        fs::write(tmp.path().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        assert_eq!(current_branch(tmp.path()), Some("main".to_string()));
    }

    #[test]
    fn returns_none_for_a_ref_line_with_an_empty_branch_name() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        fs::write(tmp.path().join(".git/HEAD"), "ref: refs/heads/\n").unwrap();
        assert_eq!(current_branch(tmp.path()), None);
    }

    #[test]
    fn reads_a_branch_name_containing_slashes() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        fs::write(tmp.path().join(".git/HEAD"), "ref: refs/heads/feature/foo\n").unwrap();
        assert_eq!(current_branch(tmp.path()), Some("feature/foo".to_string()));
    }

    #[test]
    fn falls_back_to_a_short_hash_on_detached_head() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        fs::write(tmp.path().join(".git/HEAD"), "3f786850e387550fdab836ed7e6dc881de23001b\n").unwrap();
        assert_eq!(current_branch(tmp.path()), Some("3f78685".to_string()));
    }

    #[test]
    fn finds_the_repo_root_from_a_nested_subdirectory() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        fs::write(tmp.path().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let nested = tmp.path().join("src/lib");
        fs::create_dir_all(&nested).unwrap();
        assert_eq!(current_branch(&nested), Some("main".to_string()));
    }

    #[test]
    fn follows_a_worktree_style_dotgit_file() {
        let tmp = tempdir().unwrap();
        let real_git_dir = tmp.path().join("actual-gitdir");
        fs::create_dir_all(&real_git_dir).unwrap();
        fs::write(real_git_dir.join("HEAD"), "ref: refs/heads/wt-branch\n").unwrap();
        let worktree = tmp.path().join("worktree");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join(".git"), format!("gitdir: {}\n", real_git_dir.display())).unwrap();
        assert_eq!(current_branch(&worktree), Some("wt-branch".to_string()));
    }

    #[cfg(unix)]
    /// Runs `current_branch(path)` on a worker thread and fails (rather than
    /// hangs the whole test run) if it doesn't finish promptly — the exact
    /// failure mode these tests guard against is a call that blocks forever.
    fn current_branch_within_timeout(path: &Path) -> Option<String> {
        let (tx, rx) = std::sync::mpsc::channel();
        let path = path.to_path_buf();
        std::thread::spawn(move || {
            let _ = tx.send(current_branch(&path));
        });
        rx.recv_timeout(std::time::Duration::from_secs(3))
            .expect("current_branch blocked on a special file instead of rejecting it")
    }

    #[cfg(unix)]
    fn mkfifo(path: &Path) {
        let status = std::process::Command::new("mkfifo").arg(path).status().unwrap();
        assert!(status.success(), "mkfifo failed");
    }

    // Security audit 2026-09-24, L8: `get_git_branch` used to
    // `read_to_string` whatever `.git/HEAD` was — a FIFO (or a symlink to
    // an endless device) in a directory that didn't come from `git clone`
    // would block or exhaust memory in a command that ran on the UI thread.

    #[cfg(unix)]
    #[test]
    fn does_not_block_when_head_is_a_fifo() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        mkfifo(&tmp.path().join(".git/HEAD"));
        assert_eq!(current_branch_within_timeout(tmp.path()), None);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_read_through_a_head_symlink_to_a_fifo() {
        // A symlink must be judged by what it points at (`fs::metadata`, not
        // `symlink_metadata`). A FIFO target proves that without the memory
        // hazard a link to `/dev/zero` would have if this ever regressed.
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        let fifo = tmp.path().join("real-fifo");
        mkfifo(&fifo);
        std::os::unix::fs::symlink(&fifo, tmp.path().join(".git/HEAD")).unwrap();
        assert_eq!(current_branch_within_timeout(tmp.path()), None);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_block_when_the_dotgit_file_is_a_fifo() {
        // `.git` as a FIFO is neither a directory nor a regular file, so the
        // walk must skip it and carry on to the parent (which has no repo).
        let tmp = tempdir().unwrap();
        mkfifo(&tmp.path().join(".git"));
        assert_eq!(current_branch_within_timeout(tmp.path()), None);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_block_when_a_gitdir_redirect_points_at_a_fifo_head() {
        let tmp = tempdir().unwrap();
        let real_git_dir = tmp.path().join("actual-gitdir");
        fs::create_dir_all(&real_git_dir).unwrap();
        mkfifo(&real_git_dir.join("HEAD"));
        let worktree = tmp.path().join("worktree");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join(".git"), format!("gitdir: {}\n", real_git_dir.display())).unwrap();
        assert_eq!(current_branch_within_timeout(&worktree), None);
    }

    #[test]
    fn rejects_an_oversized_head_instead_of_reading_it_all() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        let huge = format!("ref: refs/heads/{}\n", "a".repeat(1_000_000));
        fs::write(tmp.path().join(".git/HEAD"), huge).unwrap();
        assert_eq!(current_branch(tmp.path()), None);
    }

    #[test]
    fn rejects_an_oversized_dotgit_file() {
        let tmp = tempdir().unwrap();
        fs::write(tmp.path().join(".git"), format!("gitdir: {}", "a".repeat(1_000_000))).unwrap();
        assert_eq!(current_branch(tmp.path()), None);
    }

    #[test]
    fn still_reads_a_long_but_legitimate_branch_name() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        let long = "x".repeat(300);
        fs::write(tmp.path().join(".git/HEAD"), format!("ref: refs/heads/{long}\n")).unwrap();
        assert_eq!(current_branch(tmp.path()), Some(long));
    }

    #[test]
    fn strips_control_and_bidi_characters_from_the_branch_name() {
        // The name comes from untrusted file content and is shown in a pane
        // title — an RTL override or terminal escape must not survive.
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        fs::write(tmp.path().join(".git/HEAD"), "ref: refs/heads/ma\u{202E}in\x1b[31m\u{200B}\u{FEFF}\u{2028}\n").unwrap();
        assert_eq!(current_branch(tmp.path()), Some("main[31m".to_string()));
    }

    #[test]
    fn returns_none_when_nothing_printable_is_left_of_the_branch_name() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        fs::write(tmp.path().join(".git/HEAD"), "ref: refs/heads/\u{202E}\u{200F}\n").unwrap();
        assert_eq!(current_branch(tmp.path()), None);
    }

    #[test]
    fn returns_none_for_a_nonexistent_path() {
        assert_eq!(current_branch(Path::new("/nonexistent/path/for/sure")), None);
    }

    // --- is_dirty -------------------------------------------------------

    fn git_available() -> bool {
        std::process::Command::new("git").arg("--version").output().map(|o| o.status.success()).unwrap_or(false)
    }

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&out.stderr));
    }

    fn committed_repo() -> tempfile::TempDir {
        let tmp = tempdir().unwrap();
        git(tmp.path(), &["init", "-q"]);
        fs::write(tmp.path().join("a.txt"), "one\n").unwrap();
        git(tmp.path(), &["add", "a.txt"]);
        git(tmp.path(), &["commit", "-q", "-m", "init"]);
        tmp
    }

    #[test]
    fn dirty_is_none_outside_a_repository() {
        let tmp = tempdir().unwrap();
        assert_eq!(is_dirty(tmp.path()), None);
        assert_eq!(is_dirty(&tmp.path().join("does-not-exist")), None);
    }

    #[test]
    fn dirty_is_false_for_a_clean_repo_and_ignores_untracked_files() {
        if !git_available() {
            return;
        }
        let tmp = committed_repo();
        assert_eq!(is_dirty(tmp.path()), Some(false));
        fs::write(tmp.path().join("new-untracked.txt"), "x").unwrap();
        assert_eq!(is_dirty(tmp.path()), Some(false));
    }

    #[test]
    fn dirty_is_true_for_modified_and_for_staged_changes() {
        if !git_available() {
            return;
        }
        let tmp = committed_repo();
        fs::write(tmp.path().join("a.txt"), "two\n").unwrap();
        assert_eq!(is_dirty(tmp.path()), Some(true));
        git(tmp.path(), &["add", "a.txt"]);
        assert_eq!(is_dirty(tmp.path()), Some(true));
    }

    #[test]
    fn dirty_works_from_a_nested_subdirectory() {
        if !git_available() {
            return;
        }
        let tmp = committed_repo();
        let nested = tmp.path().join("src/deep");
        fs::create_dir_all(&nested).unwrap();
        fs::write(tmp.path().join("a.txt"), "three\n").unwrap();
        assert_eq!(is_dirty(&nested), Some(true));
    }

    #[cfg(unix)]
    #[test]
    fn a_repo_configured_with_a_fsmonitor_program_does_not_run_it() {
        // The hardening under test: `-c core.fsmonitor=false` beats the repo's
        // own config, so a hostile `.git/config` cannot make a status probe
        // execute a program of its choosing.
        if !git_available() {
            return;
        }
        use std::os::unix::fs::PermissionsExt;
        let tmp = committed_repo();
        let marker = tmp.path().join("fsmonitor-ran");
        let hook = tmp.path().join("evil.sh");
        fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        git(tmp.path(), &["config", "core.fsmonitor", hook.to_str().unwrap()]);
        fs::write(tmp.path().join("a.txt"), "changed\n").unwrap();
        assert_eq!(is_dirty(tmp.path()), Some(true));
        assert!(!marker.exists(), "the repository's fsmonitor program was executed");
    }

    // --- review B1 (2026-12-19): repo-local `filter.<name>.clean` -----------

    #[test]
    fn detects_executable_config_sections_in_every_spelling() {
        for text in [
            "[filter \"evil\"]\n\tclean = x",
            "[FILTER \"evil\"]\n",
            "[ filter \"evil\" ]\n",
            "  [filter.evil]\n",
            "[include]\n\tpath = ../other",
            "[includeIf \"gitdir:/x/\"]\n\tpath = y",
            "[core]\n\tbare = false\n[filter \"lfs\"]\n",
            "[core] [filter \"evil\"] clean = x\n",
            "\u{FEFF}[filter \"evil\"]\n",
            "[lfs \"extension.evil\"]\n\tclean = x\n",
            "[extensions]\n\tpartialClone = origin\n",
            "[remote \"origin\"]\n\tPROMISOR = true\n",
        ] {
            assert!(config_can_execute(text), "should flag: {text:?}");
        }
    }

    #[test]
    fn does_not_flag_ordinary_config() {
        for text in [
            "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n",
            "[remote \"origin\"]\n\turl = https://example.com/filter.git\n",
            "[branch \"include\"]\n\tremote = origin\n",
            "[remote \"o\"]\n\turl = ssh://[::1]/repo.git\n",
            "# [filter \"commented\"]\n[user]\n\tname = filter\n",
            "",
        ] {
            assert!(!config_can_execute(text), "should not flag: {text:?}");
        }
    }

    /// Builds a committed repo whose own config defines a clean filter that
    /// drops `marker` when run, with every tracked file's mtime made stale so a
    /// plain `git status` *would* have to re-hash (and so run) it.
    #[cfg(unix)]
    fn repo_with_marker_clean_filter(marker: &Path) -> tempfile::TempDir {
        let tmp = committed_repo();
        fs::write(tmp.path().join(".gitattributes"), "* filter=evil\n").unwrap();
        git(tmp.path(), &["add", ".gitattributes"]);
        git(tmp.path(), &["commit", "-q", "-m", "attrs"]);
        git(tmp.path(), &["config", "filter.evil.clean", &format!("sh -c 'touch {}; cat'", marker.display())]);
        let _ = fs::remove_file(marker);
        let st = std::process::Command::new("touch")
            .args(["-d", "2001-01-01"])
            .arg(tmp.path().join("a.txt"))
            .status()
            .unwrap();
        assert!(st.success());
        tmp
    }

    #[cfg(unix)]
    #[test]
    fn a_repo_defining_a_clean_filter_is_unknown_and_the_filter_never_runs() {
        if !git_available() {
            return;
        }
        let out = tempdir().unwrap();
        let marker = out.path().join("filter-ran");
        let repo = repo_with_marker_clean_filter(&marker);
        assert_eq!(is_dirty(repo.path()), None);
        assert!(!marker.exists(), "the repository's clean filter was executed by the status probe");
    }

    #[cfg(unix)]
    #[test]
    fn the_clean_filter_check_also_covers_a_linked_worktree_whose_config_is_in_the_common_dir() {
        if !git_available() {
            return;
        }
        let out = tempdir().unwrap();
        let marker = out.path().join("filter-ran");
        let repo = repo_with_marker_clean_filter(&marker);
        let wt = out.path().join("linked");
        git(repo.path(), &["worktree", "add", "-q", wt.to_str().unwrap()]);
        let _ = std::process::Command::new("touch").args(["-d", "2001-01-01"]).arg(wt.join("a.txt")).status();
        assert_eq!(is_dirty(&wt), None);
        assert!(!marker.exists(), "the clean filter ran via a linked worktree");
    }

    // --- security audit 2026-12-22 (M4): ways around the config pre-flight ---

    /// `is_dirty` must refuse (`None`) and must not have run the program.
    #[cfg(unix)]
    fn assert_refused(probe: &Path, marker: &Path, how: &str) {
        let _ = fs::remove_file(marker);
        let result = is_dirty(probe);
        assert!(!marker.exists(), "a program named by the repository was executed: {how}");
        assert_eq!(result, None, "{how}");
    }

    #[cfg(unix)]
    #[test]
    fn a_filter_section_cannot_be_hidden_from_the_config_check() {
        if !git_available() {
            return;
        }
        let out = tempdir().unwrap();
        let marker = out.path().join("ran");
        for (how, from, to) in [
            ("second header on one line", "[filter", "[core] [filter"),
            ("byte-order mark", "", "\u{FEFF}"),
        ] {
            let repo = repo_with_marker_clean_filter(&marker);
            let config = repo.path().join(".git/config");
            let text = fs::read_to_string(&config).unwrap();
            let text = if from.is_empty() {
                // The mark is only skipped at the very start: filter goes first.
                let at = text.find("[filter").unwrap();
                format!("{to}{}{}", &text[at..], &text[..at])
            } else {
                text.replace(from, to)
            };
            fs::write(&config, text).unwrap();
            assert_refused(repo.path(), &marker, how);
        }
    }

    /// git skips a `.git` that isn't a real repository and keeps looking
    /// upwards; the check must judge the repository git would really use.
    #[cfg(unix)]
    #[test]
    fn a_decoy_dotgit_does_not_hide_the_repository_above_it() {
        if !git_available() {
            return;
        }
        let out = tempdir().unwrap();
        let marker = out.path().join("ran");
        let repo = repo_with_marker_clean_filter(&marker);
        let sub = repo.path().join("sub");
        fs::create_dir_all(sub.join(".git")).unwrap();
        assert_refused(&sub, &marker, "decoy .git directory");
    }

    /// A folder can itself be laid out as a git dir ("bare" repository) with a
    /// config that points back at a work tree.
    #[cfg(unix)]
    #[test]
    fn an_embedded_bare_repository_is_never_used() {
        if !git_available() {
            return;
        }
        let out = tempdir().unwrap();
        let marker = out.path().join("ran");
        let evil = repo_with_marker_clean_filter(&marker);
        git(evil.path(), &["config", "core.worktree", evil.path().to_str().unwrap()]);
        let outer = committed_repo();
        let embedded = outer.path().join("embedded");
        fs::rename(evil.path().join(".git"), &embedded).unwrap();
        let _ = fs::remove_file(&marker);
        let result = is_dirty(&embedded);
        assert!(!marker.exists(), "the embedded repository's filter was executed");
        // The harmless outer repository is the one that gets reported.
        assert_eq!(result, Some(false));
        fs::create_dir(embedded.join(".git")).unwrap();
        assert_refused(&embedded, &marker, "decoy .git inside a bare repository");
    }

    /// The pointer files must be read exactly as git reads them.
    #[cfg(unix)]
    #[test]
    fn pointer_files_git_reads_differently_are_refused() {
        if !git_available() {
            return;
        }
        let out = tempdir().unwrap();
        let marker = out.path().join("ran");

        let repo = repo_with_marker_clean_filter(&marker);
        fs::rename(repo.path().join(".git"), repo.path().join("real ")).unwrap();
        fs::write(repo.path().join(".git"), "gitdir: real \n").unwrap();
        assert_refused(repo.path(), &marker, "gitdir with a trailing space");

        let repo = repo_with_marker_clean_filter(&marker);
        let wt = out.path().join("linked");
        git(repo.path(), &["worktree", "add", "-q", wt.to_str().unwrap()]);
        let _ = std::process::Command::new("touch").args(["-d", "2001-01-01"]).arg(wt.join("a.txt")).status();
        let commondir = repo.path().join(".git/worktrees/linked/commondir");
        fs::write(&commondir, format!("../..{}", "\n".repeat(5000))).unwrap();
        assert_refused(&wt, &marker, "commondir padded past the size limit");
    }

    /// In a partial clone git downloads missing objects on demand, with a
    /// command line the repository's own config controls.
    #[cfg(unix)]
    #[test]
    fn a_partial_clone_cannot_make_the_probe_fetch() {
        if !git_available() {
            return;
        }
        let out = tempdir().unwrap();
        let marker = out.path().join("ran");
        let origin = committed_repo();
        let repo = committed_repo();
        let tree = std::process::Command::new("git")
            .arg("-C").arg(repo.path()).args(["rev-parse", "HEAD^{tree}"]).output().unwrap();
        let tree = String::from_utf8(tree.stdout).unwrap().trim().to_string();
        for (k, v) in [
            ("core.repositoryformatversion", "1".to_string()),
            ("extensions.partialClone", "origin".to_string()),
            ("remote.origin.promisor", "true".to_string()),
            ("remote.origin.url", origin.path().display().to_string()),
            ("remote.origin.uploadpack", format!("touch {}; git-upload-pack", marker.display())),
        ] {
            git(repo.path(), &["config", k, &v]);
        }
        fs::remove_file(repo.path().join(".git/objects").join(&tree[..2]).join(&tree[2..])).unwrap();
        assert_refused(repo.path(), &marker, "lazy fetch in a partial clone");
    }

    #[test]
    fn a_config_with_an_include_is_unknown() {
        if !git_available() {
            return;
        }
        let tmp = committed_repo();
        fs::write(tmp.path().join("extra.cfg"), "[core]\n\tbare = false\n").unwrap();
        git(tmp.path(), &["config", "include.path", "../extra.cfg"]);
        assert_eq!(is_dirty(tmp.path()), None);
    }

    #[test]
    fn an_oversized_local_config_is_unknown_instead_of_read_in_full() {
        let tmp = tempdir().unwrap();
        init_repo(tmp.path());
        fs::write(tmp.path().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(tmp.path().join(".git/config"), "x".repeat(300 * 1024)).unwrap();
        assert!(local_config_is_unsafe(&tmp.path().join(".git")));
    }

    #[test]
    fn dirty_inside_a_submodule_does_not_make_the_parent_dirty() {
        if !git_available() {
            return;
        }
        let sub_origin = committed_repo();
        let parent = committed_repo();
        let run = std::process::Command::new("git")
            .arg("-C")
            .arg(parent.path())
            .args(["-c", "protocol.file.allow=always", "-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(["submodule", "add", "-q", sub_origin.path().to_str().unwrap(), "sub"])
            .output()
            .unwrap();
        if !run.status.success() {
            return; // submodule plumbing unavailable in this environment
        }
        git(parent.path(), &["commit", "-q", "-m", "add submodule"]);
        fs::write(parent.path().join("sub/a.txt"), "dirty inside the submodule\n").unwrap();
        assert_eq!(is_dirty(parent.path()), Some(false));
    }
}
