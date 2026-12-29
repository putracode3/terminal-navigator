# ADR-0016: "Git changes" sidebar filter — probe dirtiness with a hardened, time-bounded `git status` subprocess (amended 2026-12-20 after review B1)

- **Status:** accepted
- **Date:** 2026-12-19
- **Drivers:** Sidebar "Git changes" filter (design v3.18), ADR-0004/0005's "no C library, no heavy dependency" preference, security audit v1.7 (L8) and its note that FR-17 spawns no `git`, NFR-1/NFR-4 (lightweight, fast)

## Context

The sidebar can now be filtered to projects with **uncommitted changes**. FR-17's `git_status` answers "which branch?" by reading `.git/HEAD` as a file — no process, no config evaluation. "Is the work tree dirty?" is a different question: it compares the index (stat data + object ids) against the work tree. That cannot be answered from `HEAD`.

Each registered project folder is **untrusted input** from `git`'s point of view: a cloned or imported repo's own `.git/config` can name programs git will run (`core.fsmonitor`, hooks, filters), which is why the audit explicitly recorded that FR-17 spawns nothing.

## Options considered

**A — Shell out to `git status --porcelain`.** Exactly git's own semantics (ignore rules, submodules, sparse checkout, line-ending normalisation). Costs a process per project, and reintroduces the "repo config runs a command" class unless hardened.

**B — Link `libgit2` (`git2`) or pure-Rust `gix`.** No subprocess, but a large native or transitive-dependency addition for one boolean — against the project's stated lightweight priority and its earlier no-C-library decisions — and still needs care around the same config-driven features.

**C — Parse `.git/index` ourselves and compare mtimes/sizes.** Dependency-free but a re-implementation of git's racy-index logic; wrong answers (false clean) are likelier than false dirty, which is the worse failure for a filter. Rejected.

## Decision

**A, hardened and bounded**, in `git_status::is_dirty`, exposed as the `async` command `get_git_dirty` (off the main thread — Tauri runs a sync fn marked `async` on its blocking thread pool, not on a Tokio worker — like `get_git_branch` after L8). Layers, outermost first:

1. **Pre-flight on the repo-local config (added after review B1).** Before any process is spawned, the repository's own `config` and `config.worktree` — in the git dir and, for a linked worktree, the common dir named by `commondir` — are read (bounded, 256 KiB). If either defines a `[filter …]`, `[include]` or `[includeIf …]` section, or cannot be read, the probe returns `None` (unknown) and **git is never run**. Reason, reproduced: `git status` executes `filter.<name>.clean` for any tracked file whose stat data differs from the index (after a checkout, unzip, copy or edit), and `-c core.fsmonitor=false` does nothing about it.
2. `git -C <path> -c core.fsmonitor=false --no-optional-locks status --porcelain=v1 --untracked-files=no --ignore-submodules=all`, argv only (no shell). The `-c` override outranks every config file, so a repository cannot name an fsmonitor program. `--ignore-submodules=all` keeps git out of submodules, whose own config file the pre-flight did not read.
3. Environment: `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` removed, `GIT_OPTIONAL_LOCKS=0` (never take `index.lock` against the user's own git), `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, stdin null, stderr discarded.
4. Skipped entirely (no spawn) when `find_git_dir` finds no repository.
5. Output read bounded (one byte decides "dirty"; git is stopped once decided). 5-second timeout, then kill. **Killing never waits:** a process stuck in uninterruptible sleep on a hung mount cannot be reaped until it wakes, so reaping happens on a detached thread and the caller returns `None` at once; the normal "no output" path bounds its wait for the exit status to 1 second.
6. `None` means "unknown" (not a repo, git missing, `safe.directory` refusal, unsafe or unreadable local config, read error, timeout) and is **never** presented as clean or dirty; the filter treats it as "does not match".
7. Untracked files are not counted (`--untracked-files=no`): they are the slow part of `git status` on trees with a large un-ignored directory, and "uncommitted work" is about tracked content.
8. Frontend: probes run **only while the filter is on**, at most 4 concurrently, and are re-run on enabling, when the project list changes, and when the filter menu is opened (status goes stale the moment the user commits in a terminal). Switching the filter on discards the previous pass's ids so they are never shown as current.

Regression tests (all mutation-checked — each fails when its protection is removed): a repo whose config names a marker-writing `core.fsmonitor` program; a repo with a marker-writing clean filter and a stale-mtime tracked file (plain and via a linked worktree); an `include.path`; an oversized config; a dirty submodule not making its parent dirty.

## Consequences

- The audit's statement "the app never spawns `git`" is no longer true. `docs/security/audit-2026-07-20.md` v1.12 records the new surface; it was reviewed in v1.13 (see the amendment below).
- `git` must be on `PATH` for the filter to work; without it every project is "unknown" and the filter shows nothing (not an error).
- A repository whose local config legitimately defines a filter or include (Git LFS defines `[filter "lfs"]`) shows as "unknown" and never matches "Git changes". That is a deliberate false negative: the alternative is running an arbitrary configured program from a folder the user never opened.
- **Residual risk:** system and global git config are trusted and not inspected (they are the user's own). Any *other* repo-config key that could make plain `git status` execute something, not known today, would not be caught by the pre-flight; the one reproduced vector (clean filters) and the two named ones (fsmonitor, includes) are closed. The original draft of this ADR said the residual exposure matched "running `git status` yourself" and that `core.fsmonitor` was "the one that executes on any repo" — both were wrong (review B1, 2026-12-19) and are corrected above.
- If this proves too slow or too risky, the filter can be removed without touching anything else: the surface is one module function, one command, one frontend module.

## Amendment — 2026-12-22 (security audit M4)

The audit reproduced five ways to have a program run despite layer 1, all because the pre-flight and git could disagree about what the config says or which repository is used. Changes:

- **git is pinned to the checked repository:** the path is resolved, git starts at the top level the pre-flight found, `GIT_CEILING_DIRECTORIES` stops it from looking further up, and a top level that is itself laid out like a bare repository is refused. `--git-dir` was rejected because it disables git's `safe.directory` ownership check.
- **Pointer files** (`.git`, `commondir`) are read exactly as git reads them; one that can't be read means "unknown".
- **The config check** inspects every `[` outside comment lines, and also refuses `[lfs]`, `partialClone` and `promisor` settings.

**Consequences:** partial clones, paths whose parent folder contains a `:`, and repositories with a local `[lfs]` section are now "unknown" too. The list of refused settings is still a deny-list; the residual risk above stands.

## Amendment — 2026-12-29 (FR-25)

Replaces layer 8. The sidebar now marks projects with uncommitted changes, so the probe also runs while the filter is off, but **only for projects with an open terminal**: there the user has already chosen to work in that folder, usually with `git` itself. Every other project is still probed only while the filter is on.

- **When:** a project's terminal opens, its tab is shown, 800 ms after Enter in it (once for a burst), after a finished command (ADR-0018), and for all open projects when the window gets the focus. No timer and no file watcher.
- **Cost:** at most one `git status` per project and burst; passes keep the limit of 4 at a time.
- Rejected: marking every project all the time. It would run `git` in folders the user has not opened, for a mark on rows they are not working in.
