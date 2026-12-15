# ADR-0015: Session layout persistence — a separate machine-local `session.json`, live cwd read from the OS, flushed on window close

- **Status:** accepted
- **Date:** 2026-12-15
- **Drivers:** FR-19 (PRD v1.28), PRD Q14, NFR-1, NFR-4, NFR-5 (layout must stay out of portable config), NFR-7, CON-5 (Linux primary; macOS/Windows optional)

## Context

FR-19 restores tabs, each tab's pane split tree (with proportions), the active tab/pane and every pane's working directory on relaunch, as **fresh shells**. The PTY model (ADR-0007) is unchanged: closing the app still ends every shell. Persistent processes (a tmux-style daemon) are out of scope.

Audit of the current code (evidence, not assumption):
- The pane tree already exists, entirely in the frontend (`terminal.svelte.ts`: `LeafPane`/`SplitPane` with `sizes` fractions, `TabState.projectId`, `focusedPaneId`). It is "pure UI state" (§5.7 `layout_manager`) and is never persisted.
- `LeafPane.cwd` is the directory the pane was **spawned** in. Nothing tracks where the shell has since `cd`-ed: there is no OSC 7 handling, and `pty_manager` does not expose a live cwd.
- Window close is the custom title bar's `tauriWindow.close()` (ADR-0013); there is no Rust-side close hook today.
- `config_sync` (FR-07) exports/imports the project data file only; `settings.json` is separate (ADR-0009).

## Options considered

### Where to store the layout

**A — A field inside `settings.json`.** No new file. But `Settings` is user *preferences* validated and rewritten as a whole on every save; the layout is high-churn machine state, so every pane split would rewrite and re-validate the preferences file, and a corrupt layout would risk the preferences. It also muddies "what is a preference".

**B — A new `session.json` beside `settings.json`, owned by a new module `session_store`.** Same `app_data_dir()` (already `0700`), same atomic temp-file + rename write. Layout churn and failures are isolated from preferences and from the project data file. Trivially excluded from export/sync because `config_sync` only touches the project data file.

**C — Inside the project data file.** Rejected outright: that file is the git-trackable/exported artifact (NFR-5), and a layout is machine-specific (paths differ per device).

### How to get a pane's *current* directory

**A — OSC 7 emitted by the shell.** Needs per-shell configuration (zsh/bash prompt hooks); fails silently for any shell not set up — the same class of environment-dependent breakage as the `TERM` bug (`ec19eff`).

**B — Read the shell process's cwd from the OS (`/proc/<pid>/cwd` on Linux), through `pty_manager`.** Works for any shell with no user configuration. `portable-pty`'s `Child::process_id()` already gives the pid. Linux-only; other OSes fall back to the pane's spawn cwd (acceptable under CON-5).

**C — Spawn cwd only.** Zero new code, but a pane the user `cd`-ed around in restores to where it *started* — contradicts FR-19's "directory that pane was in at close time".

### How to save "on clean close"

**A — Frontend calls `save_session` from the close button.** Misses any other close path (Alt+F4, WM close, `Ctrl+Q` if bound).
**B — Rust `CloseRequested` handler flushes the last known layout, re-resolving live cwds.** Covers every close path and runs before PTYs are torn down.

## Decision

- **Store:** Option B — new module **`session_store`**, file `session.json` in `app_data_dir()`, written with the same atomic write pattern as `settings_store`. It is the exclusive owner of the `SessionLayout` entity. No `crypto`, no unlock gate.
- **Live cwd:** Option B — `pty_manager` gains a read-only `live_cwd(session_id) -> Option<PathBuf>`; it never persists anything itself. Falls back to the leaf's spawn cwd when unavailable (non-Linux, shell already exited, pid gone).
- **Saving:** the frontend sends a *snapshot* (`save_session`) after layout-changing actions, debounced (~500 ms); the backend keeps the latest snapshot in memory and writes it. A `CloseRequested` handler in `lib.rs` performs a final flush that resolves live cwds first (Option B above). Because `cd` produces no layout event, a low-frequency refresh (every ~30 s while any pane exists) re-resolves live cwds so a crash/kill loses at most that window of `cd` history.
- **Restoring:** `load_session` returns a *validated* layout (missing directories replaced by the platform home dir; project ids not in `project_store` nulled). The frontend rebuilds the tree and spawns each leaf as a **plain shell** via the existing `split_pane` path — never the auto-run path (FR-04) — so no new spawn command exists.
- **Opt-out:** a `restore_session: bool` preference (default `true`) in `settings_store`, per ADR-0009's pattern.
- **Launch ordering rule:** layout saves are suppressed until the launch decision (restore vs. FR-01 Home auto-open) has finished; otherwise the empty pre-restore workspace would overwrite the saved layout.

## Consequences

- One new persisted file, one new Rust module, one new `Settings` field, two small commands (`get_session`, `save_session`) plus the `CloseRequested` hook — the only frontend↔backend schema is the snapshot below.
- `pty_manager` gains its first OS-specific read (`/proc`); it is isolated behind `live_cwd` and degrades to spawn cwd elsewhere.
- Layout survives crashes only up to the last snapshot; `cd` history survives up to the refresh interval. FR-19's "cwd change" save trigger is therefore implemented as the periodic refresh, not an event (PRD wording to be aligned).
- `session.json` schema is versioned (`version: 1`); an unknown version, corrupt JSON or missing file is treated as "no session" and never blocks launch.
- **Revisit if:** persistent processes (PRD option B) are ever wanted — that changes the PTY ownership model (ADR-0007) and supersedes the "fresh shell" half of this ADR; or if cross-device layout sync is wanted (then the machine-local exclusion must be revisited).

## Snapshot shape (contract between frontend and `session_store`)

```jsonc
{
  "version": 1,
  "activeTabId": "t2",              // opaque ids; regenerated on restore
  "tabs": [{
    "id": "t1",
    "projectId": "uuid-or-null",     // null = plain terminal
    "projectName": "Home",
    "focusedLeaf": 0,                // index among the tab's leaves, depth-first (ids are runtime-only)
    "root": {                        // PaneNode
      "type": "split", "direction": "row", "sizes": [0.5, 0.5],
      "children": [
        { "type": "leaf", "cwd": "/home/u/proj", "sessionId": "runtime-id" },
        { "type": "leaf", "cwd": "/home/u/proj/src", "sessionId": "runtime-id" }
      ]
    }
  }]
}
```
`sessionId` exists in the *incoming* snapshot only so the backend can resolve each pane's live cwd; it is stripped before writing and never read back. Session ordinals (`Session {n}`) are recomputed on restore, not stored.
