# ADR-0016: "Git changes" sidebar filter — probe dirtiness with a hardened, time-bounded `git status` subprocess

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

**A, hardened and bounded**, in `git_status::is_dirty`, exposed as the `async` command `get_git_dirty` (off the main thread, like `get_git_branch` after L8):

- `git -C <path> -c core.fsmonitor=false --no-optional-locks status --porcelain=v1 --untracked-files=no`, argv only (no shell). A `-c` override outranks every config file, so a repository cannot make the probe run its fsmonitor program. Regression test: a repo configured with a marker-writing fsmonitor script must not run it (verified to fail when the flag is removed).
- Environment: `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` removed, `GIT_OPTIONAL_LOCKS=0` (never take `index.lock` against the user's own git), `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, stdin null, stderr discarded.
- Skipped entirely (no spawn) when `find_git_dir` finds no repository.
- Output read bounded (one byte decides "dirty"; git is killed once decided). 5-second timeout, then kill → `None`.
- `None` means "unknown" (not a repo, git missing, `safe.directory` refusal, timeout) and is **never** presented as clean or dirty; the filter treats it as "does not match".
- Untracked files are not counted (`--untracked-files=no`): they are the slow part of `git status` on trees with a large un-ignored directory, and "uncommitted work" is about tracked content.
- Frontend: probes run **only while the filter is on**, at most 4 concurrently, and are re-run on enabling, when the project list changes, and when the filter menu is opened (status goes stale the moment the user commits in a terminal).

## Consequences

- The audit's statement "the app never spawns `git`" is no longer true. `docs/security/audit-2026-07-20.md` v1.12 records the new surface and its mitigations as **unaudited** — it needs the auditor's pass.
- `git` must be on `PATH` for the filter to work; without it every project is "unknown" and the filter shows nothing (not an error).
- Residual risk accepted for now: `git status` still honours other repo-config features (e.g. `core.untrackedCache`, filters during stat-dirty refresh via `filter.<name>.clean` when content must be compared). Those only run for files whose stat data changed and are the same exposure the user has by running `git status` in that folder themselves; `core.fsmonitor` was the one that executes on *any* repo and is closed. Revisit if the audit disagrees.
- If this proves too slow or too risky, the filter can be removed without touching anything else: the surface is one module function, one command, one frontend module.
