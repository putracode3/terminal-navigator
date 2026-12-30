# System Architecture — Terminal Navigator

> Version 1.53 · 2026-12-29 · Status: approved
> Package: architecture.md (this file) · adr/ (decision records)
> Downstream: db-schema-designer → §5 (optional/light-touch — see note) · backend-implementer → all · design-implementer → §5.7 + §7 (frontend structure)
> Source PRD: docs/prd-terminal-navigator.md (v1.29)

## 1. System overview

Terminal Navigator is a single-user Rust + Tauri desktop application that replaces the author's Tilix + zsh workflow. It stores a list of local project entries (path, auto-run setup commands, notes) and lets the user open a terminal already `cd`-ed into a project's path with one click. Terminals live in a Tilix-style tab + split-pane grid: each project opens in a new tab, and any tab can be split into multiple independently-running terminal panes. All data (paths, commands, notes) is stored in a single plain local file — no master password, no encryption at rest (ADR-0014; see §9 for the migration path off the previous encrypted format). There is no server, no network calls, and no multi-user concern — everything runs on one machine for one person.

## 2. Non-functional requirements & constraints

NFR-1: Performance — opening a terminal + running its auto-command must feel instant (no perceptible app-side lag before the shell takes over).
NFR-2: Availability — N/A, local single-user desktop app.
NFR-3: Security / data sensitivity — paths, commands, and notes may contain credentials/API keys; stored as a plain local file, protected only by OS filesystem permissions (0600/0700); no network transmission. Encryption at rest was tried (ADR-0005) and removed (ADR-0014) as not worth the daily-use friction for a single-user local tool.
NFR-4: Scalability — personal scale only (tens to low hundreds of projects); not designed for large multi-team catalogs.
NFR-5: Portability — config must be git-trackable and/or export/importable across devices.
NFR-6: Learnability — author is new to Rust and Tauri; favor mature, well-documented, pure-Rust-where-possible libraries over cutting-edge/exotic choices.
NFR-7: Resource efficiency — app must be lightweight, fast to start, and memory-friendly, especially with several concurrent PTY sessions/panes open for long periods.
NFR-8: N/A as of ADR-0014 — there is no unlock state left to gate against. Historically required that non-sensitive preferences (theme, keybindings, sidebar position — FR-13) not require an unlock step to read or apply; kept here for changelog continuity only, no longer a live constraint.
CON-1: Solo developer, casual side-project pace, no fixed schedule.
CON-2: Author's first project in Rust and Tauri.
CON-3: No hard deadline.
CON-4: Tooling/libraries must be free / open-source — no paid dependencies or services.
CON-5: Primary target OS is Linux; Windows/macOS support is optional, not required for MVP.

## 3. System context

```mermaid
graph TB
    User(("Solo Developer<br/>(single user)"))
    App["Terminal Navigator<br/>(Tauri desktop app)"]
    FS[("Local Filesystem<br/>project folders + plain data file")]
    Shell["OS Shell (zsh/bash)<br/>spawned via PTY, one per pane"]
    Git["Git (manual, user-driven)<br/>syncs the encrypted data file across devices"]

    User -->|manage projects, open terminals, type commands| App
    App -->|read/write| FS
    App -->|spawns PTY per pane| Shell
    User -->|commits/pulls data file manually| Git
```

- **Local Filesystem** — project directories the app launches terminals into, the single plain data file holding all project data (ADR-0014), and (since FR-13) a separate `settings.json` holding non-sensitive preferences (ADR-0009) — both plain files now, distinguished only by content, not by protection level.
- **OS Shell** — one PTY-spawned shell process per open pane; the app never talks to a shell except through a PTY.
- **Git** — not integrated into the app; the user manually commits/pulls the data file as part of their own dotfiles-style workflow (NFR-5).

## 4. Architecture style

**Single Tauri desktop app, modular monolith** — Rust backend (Tauri core) split into cohesive modules, paired with a Svelte frontend (webview). No distribution of any kind: this is single-user, single-process, single-machine software, so a services split would add pure overhead with no NFR to justify it. See ADR-0001.

## 5. Module decomposition

### 5.1 project_store (Rust)
- **Responsibility:** CRUD for project entries; holds the in-memory + persisted sidebar tree of projects and folders.
- **Owns entities:** `Project` (id, name, path, setup_commands, notes, created_at/updated_at — field-level detail is backend-implementer's concern, not architecture's); `Folder` (id, name, ordered `members: Vec<Project>` — FR-11, v1.4/ADR-0011).
- **Depends on:** `crypto`, but only for the one-time migration path (ADR-0014) — no dependency on any new read/write.
- **Notes:** Sole owner of `Project` and `Folder`. No other module reads/writes project or folder data directly — `pty_manager` and `command_runner` go through this module (a `find_project(id)` lookup, not a flat list index — see below) to read a project's path/commands.
- **FR-11, v1.4 (ADR-0011):** persisted root is `Vec<SidebarEntry>` (`SidebarEntry::Project` | `SidebarEntry::Folder`), replacing the pre-FR-11 bare `Vec<Project>` — a `Folder` owns its members directly (`Vec<Project>`), so a Vec's own order *is* position (top-level and within a folder alike), flat-only nesting is enforced by the type system (a `Folder` cannot contain a `SidebarEntry`, only a `Project`), and an empty folder is removed by filtering rather than by a referential-integrity sweep. The file carries a magic-byte version marker ahead of the `bincode` payload so `load` can tell a pre-FR-11 file (bare `Vec<Project>`, no marker), the old AES-GCM envelope, and the current plain `StoreData` shape apart, transparently upgrading in memory and immediately re-persisting in the new marked format from within `load` itself — no explicit migration step, and a purely read-only session still upgrades the file on disk. `list()`'s old flat-slice accessor is gone; downstream consumers use `entries()` (for the IPC tree DTO) and `find_project(id)` (for `command_runner`/`pty_manager`'s existing by-id reads) instead.
- **Removed, ADR-0014:** the encrypted-envelope write path and the `locked`/`unlock` state machine. `load` no longer requires a password except transiently, during the one-time migration of a pre-existing encrypted file (see `crypto`, below).
- **FR-01, v1.13 (2026-08-12):** `load` takes an `Option<PathBuf>` default-home hint (resolved once at startup via Tauri's `path().home_dir()`, stored on `AppState`). Consulted only if the given path exists on disk. **Amended v1.18 (2026-09-24, debugger session):** originally applied only when `data_file` didn't exist yet; that left every install predating the seed without a "Home" entry. It now goes through `ensure_home_entry`, which `load` calls on *every* load (fresh or existing file): if no project named "Home" exists anywhere in the tree (top level or in a folder — same by-name lookup as the delete protection), one is inserted at index 0 and persisted. A failed persist of the heal is non-fatal in `load` (warning, in-memory Home for the session). `migrate_and_load` and `import_config` call it too, since neither goes through the fresh-file branch. Consequence: Home is genuinely permanent — deleting it is rejected (`ProtectedEntry`), and renaming it away is undone on the next load.
- **FR-18 / "Add project here", v1.26 (2026-12-15):** `add` is now a thin delegate to a new `add_to(input, MoveDestination)` — `TopLevel` is the plain Add Project form, `Folder(id)` appends to the end of that folder's member list (exactly where a drop on the folder header itself puts a row). The destination is validated *before* anything is inserted or persisted, so a missing folder returns `NotFound` with the store and the file untouched: `move_project` may validate after detaching because it still holds the project it must not lose, whereas an add has no such held value and simply must not create one. `ProjectInput` and its validation are shared by both paths; no new entity, no schema change. The IPC command `add_project` therefore takes an `Option<MoveDestinationDto>` — a plain add sends JSON `null` for `destination` (the argument is always present, never omitted), a folder add sends `{ "type": "folder", "folderId": … }`. No new command and no new DTO type: it reuses `move_project`'s existing destination shape.

### 5.2 crypto (Rust) — scope reduced, ADR-0014
- **Responsibility:** Migration-only. Decrypt a legacy AES-GCM-encrypted data file (using a password supplied once by the user) so `project_store` can rewrite it in the current plain format. No longer used for any new write, and no longer derives keys for anything but this one-time read.
- **Owns entities:** none (a service module, not a data owner).
- **Depends on:** none.
- **Notes:** Formerly the only module that ever held a derived key in memory (ADR-0005, superseded). Slated for full removal, along with the `argon2`/`aes-gcm`/`subtle` dependencies, once the author confirms their own live data file has been migrated at least once — see ADR-0014's "explicitly deferred" note. Until then it stays, since it's the only thing that can still read the author's pre-existing file.

### 5.3 pty_manager (Rust)
- **Responsibility:** Spawn and track one PTY session per open pane; stream I/O between each PTY and its frontend pane over Tauri events, including notifying the frontend when the shell exits on its own (`pty://exit/{session_id}`, no payload — user typed `exit`, shell crashed, etc.), so the pane can close itself the same way a user-initiated "Close pane" would.
- **Owns entities:** `PtySession` (id, working_dir, process handle) — runtime-only, never persisted.
- **Depends on:** `command_runner` (to feed auto-run commands into a freshly spawned session).
- **Output gate (v1.23, ADR-0007 addendum):** a session's output chunks and its exit notification are held inside an `OutputGate` until the frontend calls `attach_terminal(session_id)` (once per session, after both its event listeners are registered), then flushed in order and streamed live. Bounded at 1 MiB (oldest whole chunks dropped), opens itself after 10 s if no attach ever arrives (`attach_terminal` is an `async` command), and an attach that beats its `spawn` is remembered (bounded) and applied by `spawn`. Fixes early output being dropped before the frontend's `listen()` existed.
- **Notes:** Closing a pane tears down exactly its own `PtySession`; sessions are fully independent of each other. A session whose shell exited on its own is *not* torn down by `pty_manager` itself — it stays registered (inert) until the frontend reacts to the exit event by calling the normal close IPC command, same cleanup path either way. **Input (v1.33):** `write` only queues; each session has its own writer thread, so a program that stops reading blocks nothing but its own input. No blocking pty call or child wait may run under the `sessions` lock or on the main thread. **Output (v1.34):** reads are joined into batches before they become events: the first chunk after a quiet moment goes out at once, the rest at most every 8 ms or per 64 KB. See ADR-0003, ADR-0007 (addenda 2026-12-22).
- **Finished commands (v1.39, FR-22, ADR-0018):** `finished_commands` samples each pty's foreground process group; `command_watch` turns the samples into "command X finished after N seconds". `commands::watch_commands` calls it once a second and emits `command-finished`.

### 5.4 command_runner (Rust)
- **Responsibility:** Write a project's configured setup command(s) into a freshly spawned PTY session before handing control to the user.
- **Owns entities:** none.
- **Depends on:** `project_store` (to read a project's configured commands).

### 5.5 config_sync (Rust)
- **Responsibility:** Export the current data file to a chosen location; import (replace) it from a chosen file.
- **Owns entities:** none.
- **Depends on:** none, as of ADR-0014 — import validates the plain file's shape directly (magic-byte marker check, §5.1), no decrypt step.
- **Notes:** MVP import is replace-only, not merge. See ADR-0008.

### 5.6 settings_store (Rust) — added FR-13, v1.1
- **Responsibility:** Load/save the app's non-sensitive preferences (theme preset id, keybinding map, sidebar position, sidebar width) to a plaintext `settings.json`, independent of whether `project_store` is unlocked.
- **Owns entities:** `Settings` (theme_preset: String, keybindings: HashMap<String, String>, sidebar_position: enum, sidebar_width: u32 — FR-18, v1.26).
- **FR-19, v1.27 (2026-12-15):** gains `restore_session: bool` (default `true`, `#[serde(default)]` so every pre-existing `settings.json` loads and means "on") — the Settings toggle "Restore previous session on launch". The layout itself is *not* here; it lives in `session_store` (§5.6b, ADR-0015).
- **FR-22, v1.39:** gains `notify_command_finished: bool`, default on.
- **FR-21, v1.38:** gains `scrollback_lines: u32`, one of `SCROLLBACK_CHOICES` (1,000 / 5,000 / 20,000). Any other value becomes the default 5,000 on **read and write**, which bounds memory per pane and keeps one option selected in Settings. `settings.svelte.ts` mirrors the list. Its setter saves first and changes the in-memory value after, unlike the other setters, because open terminals trim at once and a rollback could not bring the lines back.
- **FR-18, v1.26 (2026-12-15):** `sidebar_width` is an **integer px** value sitting beside `sidebar_position` — the same kind of chrome preference, so no new store, file, or IPC concept (ADR-0009). It is clamped into 180–480 on **read and write** (`clamp_sidebar_width`), so a hand-edited or corrupt file degrades to a usable width instead of an off-screen sidebar, and `save_settings` cannot persist an out-of-range value either; the clamp constants are duplicated in `tokens.css`/`settings.svelte.ts` on purpose (rem for the design system, px for the drag) and must stay in lockstep. The 50%-of-window cap is *not* here: it is a frontend display rule, and writing it back would turn a temporary window size into the user's stored preference (PRD FR-18 edge case). `#[serde(default = "default_sidebar_width")]` is load-bearing — `load` treats an unparseable file as `Corrupted` rather than falling back to defaults, so every `settings.json` written before this field existed must still parse.
- **Depends on:** none — no `crypto` dependency, by design (NFR-8).
- **Notes:** Not gated by unlock; commands built on this module must remain callable before `unlock`. Validates keybinding conflicts generically (no two actions share one combo) without needing to know what any action does. See ADR-0009.

**Default keybinding registry (FR-13, extended nine times post-FR-13: zoom, tab-cycling, close-session, sidebar-toggle, pane-move, search-focus, active-toggle/clear-search, find, then sync-input).** Resolved during the FR-13 pass: the audit found only 2 real app shortcuts existed before FR-13 (both in `terminal_view`); 4 more were new actions that feature introduced (in `layout_manager`), not previously bindable by any means. The registry must stay extensible for more actions later — 2 more (`terminal.zoomIn`/`terminal.zoomOut`) were added in a follow-up pass, 2 more after that (`terminal.nextTab`/`terminal.previousTab`), 4 more after that (`pane.moveLeft`/`moveRight`/`moveUp`/`moveDown`, v1.17), 1 more after that (`sidebar.search`, v1.25), and 2 more after that (`sidebar.toggleActive`/`sidebar.clearSearch`, v1.32), and 1 more after that (`terminal.find`, v1.37), and 1 more after that (`terminal.syncInput`, v1.40), confirming that extensibility repeatedly — nothing broader ("every widget's Escape/Tab/Arrow" navigation, audited in `Modal.svelte`/`Menu.svelte`/`PaneNodeView.svelte`, is intrinsic widget behavior, not a rebindable app action):

| Action id | Default combo | Owning frontend module |
|---|---|---|
| `clipboard.copy` | Ctrl+Shift+C | `terminal_view` |
| `clipboard.copyParagraph` | Ctrl+Alt+C | `terminal_view` |
| `clipboard.paste` | Ctrl+Shift+V | `terminal_view` |
| `pane.splitBottom` | Alt+Shift+D | `layout_manager` |
| `pane.splitRight` | Alt+Shift+R | `layout_manager` |
| `pane.moveFocusLeft` | Alt+ArrowLeft | `layout_manager` |
| `pane.moveFocusRight` | Alt+ArrowRight | `layout_manager` |
| `pane.moveFocusUp` | Alt+ArrowUp | `layout_manager` |
| `pane.moveFocusDown` | Alt+ArrowDown | `layout_manager` |
| `pane.moveLeft` | Alt+Shift+ArrowLeft | `layout_manager` |
| `pane.moveRight` | Alt+Shift+ArrowRight | `layout_manager` |
| `pane.moveUp` | Alt+Shift+ArrowUp | `layout_manager` |
| `pane.moveDown` | Alt+Shift+ArrowDown | `layout_manager` |
| `terminal.zoomIn` | Ctrl+= | `terminal_view` |
| `terminal.zoomOut` | Ctrl+- | `terminal_view` |
| `terminal.find` | Ctrl+Alt+F | `terminal_view` |
| `terminal.syncInput` | Alt+Shift+S | `layout_manager` |
| `terminal.closeSession` | Ctrl+Shift+W | `layout_manager` |
| `terminal.nextTab` | Ctrl+Tab | `layout_manager` |
| `terminal.previousTab` | Ctrl+Shift+Tab | `layout_manager` |
| `sidebar.toggle` | Ctrl+B | `layout_manager` (dispatch) / `project_list_ui` (`appStore.toggleSidebar`) |
| `sidebar.search` | Ctrl+F | `layout_manager` (dispatch) / `project_list_ui` (`appStore.focusSearch`; field rendered by `TitleBar.svelte`) |
| `sidebar.toggleActive` | Alt+Shift+A | `layout_manager` (dispatch) / `project_list_ui` (`appStore.toggleFilter("active")`) |
| `sidebar.clearSearch` | Ctrl+Shift+F | `layout_manager` (dispatch) / `project_list_ui` (`appStore.clearSearch` — query only; filters and focus untouched) |

**Backfill rule (v1.32):** when `settings_store` loads a file older than an action, it adds that action's default combo **unless another action already uses the combo** — a duplicate would make `validate()` reject every later save. The new action then stays unbound ("—" in Settings) until the user rebinds it.

`pane.splitBottom`/`pane.splitRight` reuse the existing `split_pane` Tauri command and drag-to-split semantics (FR-08) — same operation, triggered from a keybinding against the currently-focused pane instead of a drag target. `pane.moveFocus*` is purely a frontend focus change (no IPC call) via `layout_manager`'s pane-tree adjacency lookup. `pane.moveLeft`/`moveRight`/`moveUp`/`moveDown` (v1.17) are the keyboard equivalent to drag-to-move (components.md v3.1) — closes that feature's own accessibility `⚠️ TBD`. Also purely frontend, no IPC call: `terminalStore.movePaneInDirection` reuses `pane.moveFocus*`'s own `findPaneInDirection` geometric-neighbor lookup to find which pane is adjacent, then relocates the *focused* pane onto it via `movePaneWithinTab` (the same detach-and-graft the drag path uses) — a no-op at the edge of the grid or when the focused pane is its tab's only one, same rule `pane.moveFocus*` already follows. Alt+Shift+Arrow pairs with plain Alt+Arrow (`pane.moveFocus*`) the same way `pane.splitBottom`/`pane.splitRight`'s Alt+Shift+D/R already pairs with a plain-Alt sibling action in this registry. `settings_store::load` backfills any action id missing from an already-persisted `keybindings` map with its current default (`backfill_missing_keybindings`, added alongside this extension) — necessary because, unlike a whole missing settings.json *field* (`#[serde(default)]`), a `HashMap`'s missing individual keys aren't restored by serde on their own; without the backfill, every prior registry extension (zoom, tab-cycling, sidebar-toggle, and now pane-move) would stay permanently unreachable for any install whose settings.json predates it. `terminal.zoomIn`/`zoomOut` are a pure `terminal_view` concern (xterm.js font-size adjustment + refit) — no IPC call either; **not yet implemented as of this table update**, this is a registry-only extension (settings_store defaults + frontend registry), the actual zoom mechanism is a separate, still-pending design-implementer pass. A companion Ctrl+Scroll (mouse wheel) gesture for the same zoom action is also planned but is a fixed gesture, not itself a rebindable entry in this table — the same relationship `pane.splitBottom`'s keybinding has to drag-to-split's fixed gesture for the same underlying operation. `terminal.nextTab`/`previousTab` switch which *tab* is active (`terminalStore.activeTabId`) — a different concept from `pane.moveFocus*`, which moves focus between panes within one already-active tab; also not yet implemented as of this table update, `layout_manager`'s job in the next pass (a `terminalStore` cycle-tab method + `TerminalArea.svelte` keydown wiring, same capture-phase pattern as the pane shortcuts). `terminal.closeSession` closes the **focused pane**, not the whole tab — the tab closes with it only when that pane was its last one, which is `terminalStore.closePane`'s existing rule, so the shortcut reuses `TerminalArea.svelte`'s `handleClosePane` verbatim (including its `close_terminal` IPC teardown and `terminal-registry` disposal) rather than introducing a second close path. Named `closeSession` rather than `closePane` to match the user-facing vocabulary the sidebar already uses ("Close terminal"), and defaulted to Ctrl+Shift+W for parity with Tilix/Terminator, the tools this app's terminal behavior is modeled on. `sidebar.toggle` drives the existing manual full-hide control (components.md "Sidebar show/hide toggle", already exposed as a button in `Sidebar.svelte` since FR-13 v1.4) — this extension only adds the keyboard trigger, no new UI; it ships wired, not registry-only, same as `terminal.closeSession`. Deliberately checked in `TerminalArea.svelte`'s `handleGlobalKeydown` *before* the `!tabId || !tab` guard the other actions share, since hiding/showing the sidebar has no dependency on an active tab or focused pane existing. Defaulted to Ctrl+B for parity with the same binding in VS Code and most terminal multiplexers' sidebar/tree-toggle convention. `sidebar.search` (v1.25) moves keyboard focus into the Title Bar's project search field and selects its current query (the browser's own Ctrl+F convention, so typing replaces the old search). No new UI — the field has existed since v2.8 — and no IPC; `TerminalArea.svelte`'s `handleGlobalKeydown` checks it before the `!tabId || !tab` guard for the same reason as `sidebar.toggle` (search is sidebar chrome, reachable on the empty-state view), bumps `appStore.searchFocusRequest`, and `TitleBar.svelte` — which owns the input element — performs `focus()`/`select()` in an `$effect` keyed on that counter. A counter rather than a boolean so a repeat press re-fires the effect; `0` is the initial value so first mount never auto-focuses the field.

**Gap found while adding these last two (KeybindingRow.svelte, unrelated to this table) — since fixed:** the Settings panel's rebind-capture logic checked `event.key === "Tab"` to let Tab move focus normally within the modal while another row records — but `event.key` is `"Tab"` regardless of held modifiers, so `Ctrl+Tab`/`Ctrl+Shift+Tab` could never actually be *captured* through that UI; every attempt cancelled recording instead. Resolved in the design-implementer pass that implemented tab-cycling: the check now only cancels for *bare* Tab (or Shift+Tab — Shift alone isn't a "required modifier," see `hasRequiredModifier`), so a modified Tab falls through to normal capture like any other combo.

### 5.6a git_status (Rust) — added FR-17, v1.10
- **Responsibility:** Given a directory path, determine its current git branch (or a detached-`HEAD` short commit hash), for display in a pane's title.
- **Owns entities:** none (a stateless, read-only service module).
- **Depends on:** none.
- **Notes:** Reads `.git/HEAD` directly (walking up parent directories, and following a worktree/submodule's `.git` *file* indirection when present) rather than shelling out to `git` or linking `libgit2` — same pure-Rust, no-C-library preference ADR-0004/0005 made for storage/crypto, and no per-lookup process-spawn cost (NFR-7). **Hardened v1.20 (security audit L8):** every read goes through one helper that requires a *regular file* (`fs::metadata`, so symlinks to FIFOs/devices are rejected) no larger than 4096 bytes before opening it, and the returned branch name is stripped of control/bidi characters; the `get_git_branch` command is `#[tauri::command(async)]` so filesystem access to untrusted directories never runs on the UI thread. Not a git repository (or any read failure) is `None`, not an error — mirrors `commands::path_exists`'s "smallest possible surface, boolean/optional result, no broader filesystem access exposed" shape.
- **Extended (v1.29, ADR-0016):** gains `is_dirty(path)` — "does this work tree have uncommitted changes to tracked files" — used by the sidebar's "Git changes" filter, and since v1.44 for projects with an open terminal (FR-25), via the new `async` command `get_git_dirty`. This is the one place the backend **spawns `git`** (the branch lookup above still never does): a hardened, time-bounded (5s) `git status --porcelain=v1 --untracked-files=no --ignore-submodules=all` (`-c core.fsmonitor=false`, `--no-optional-locks`, scrubbed `GIT_*` env, argv only), **preceded by a pre-flight that refuses to run git at all when the repo-local config defines `[filter]`/`[include]`/`[includeIf]` sections** (review B1), skipped entirely for non-repositories, result `Option<bool>` where `None` = unknown. See ADR-0016 for why a subprocess rather than `libgit2`/`gix`, and for the residual risk.

### 5.6b session_store (Rust) — added FR-19, v1.27
- **Responsibility:** Persist and restore the workspace *layout* (tabs, pane split trees with proportions, active tab/pane, each pane's working directory and project association) as a machine-local file, so a relaunch can rebuild the workspace with fresh shells. Does **not** persist processes, scrollback or auto-run state (PTY model unchanged, ADR-0007).
- **Owns entities:** `SessionLayout` (version, active tab, tabs → pane tree). Stored as `session.json` in `app_data_dir()`, written atomically (temp file + rename). Machine-local: **never** part of FR-07 export/import (`config_sync` only touches the project data file).
- **Depends on:** `pty_manager` (read-only `live_cwd(session_id)` — `/proc/<pid>/cwd` on Linux, falling back to the pane's spawn cwd elsewhere or if the shell is gone) and `project_store` (read-only, to null out project ids that no longer exist on load). The thin command layer calls both and passes plain values in, so `session_store` itself is file I/O + validation only.
- **API (commands, thin handlers):** `get_session` → validated `Option<SessionLayout>` (missing dir → platform home; unknown project id → `null`; corrupt/unknown-version/empty → `None`); `save_session(snapshot)` → keeps the latest snapshot in memory and schedules a write. A `CloseRequested` handler in `lib.rs` does the final flush *before* PTYs are torn down, re-resolving live cwds, so every close path (title-bar button, WM close) is covered.
- **Notes:** snapshot shape in ADR-0015. Saves debounced (~500 ms) on layout changes, plus a ~30 s refresh while any pane exists (a `cd` raises no layout event). The frontend suppresses saves until the launch decision (restore vs. FR-01 Home auto-open) has completed, so the empty pre-restore workspace cannot overwrite the saved layout. See ADR-0015.

### 5.6c notifier (Rust) — added FR-22, v1.39
- **Responsibility:** Show a desktop notification about one pane over D-Bus and report a click on it (`notification-activated`, payload: session id). Owns the ids of open notifications, runtime-only. Text is stripped of control characters, bounded and markup-escaped here.
- **Depends on:** no other module. **API:** `show_notification` (`async`: it waits on D-Bus). Click rules: ADR-0018.

### 5.6d remote_access (Rust) — added FR-24, v1.41
- **Responsibility:** Show the app's terminals on a paired phone (ADR-0019, which holds the security rules). Parts: `server` (HTTP and WebSocket on `127.0.0.1`), `pairing` (one-time code, confirmation on the desktop), `devices` (paired phones), `tailscale` (the `tailscale serve` child process), `secret`.
- **Owns entities:** paired devices, in `remote.json` in `app_data_dir()`, mode 0600, token hashes only. Machine-local, never part of FR-07 export. Everything else is runtime-only.
- **Depends on:** `pty_manager` (`watch`: a second receiver of a session's output; `write` for input from the phone). Everything it needs from the app, including the frontend's files, comes through the `RemoteHost` trait, implemented in the command layer.
- **API:** commands `remote_status`, `remote_start`, `remote_stop`, `remote_offer_pairing`, `remote_cancel_pairing`, `remote_answer_pairing`, `remote_remove_device`, `remote_deliver_snapshot`; events `remote-changed` (read the status again) `remote-snapshot` (the frontend answers with a pane's screen) and `remote-fit` (a terminal takes a phone's size, or its pane's again; `src/lib/phone-size.svelte.ts`). The phone's protocol is the `FromPhone` / `ToPhone` enums in `server.rs`.
- **Rule:** whether a phone may type is decided in `server` (`Typing`), never by the page.
- **Rule:** setup commands and notes must never enter `RemoteTab` / `RemotePane`.

**Several terminals (FR-29, v1.49).** Messages from the phone: `view {sessions}` (the whole set on screen; only new ones get a snapshot; at most 64), `unlock`, `lock`, `input {session, data}`, `fit {session, size}` (one terminal has the phone's size at a time) and `start {project}`. `input` and `fit` count only for a viewed session; `input`, `fit` and `start` only while typing is unlocked. `workspace` holds `tabs` (id, name, project id, pane tree with sizes) and `projects` (id, name, sidebar folder). `start` becomes the event `remote-open-project`, which the frontend handles like a click in the sidebar. On the phone: `RemotePage` → `RemoteWorkspace` (bar, panes, keys) → `RemoteTerminal`, `RemoteDrawer`, `RemoteList`; `layout.ts` computes the places, so turning the phone never creates a terminal again.

**Adding and closing panes (v1.51).** `split {session}` and `close {session}` count only for a viewed session while typing is unlocked; `split` also only below 64 viewed terminals. They become the events `remote-split-pane` and `remote-close-pane`, which `TerminalArea` handles: `splitForPhone` divides the pane's longer side, computed from the pane tree so that it works in a hidden tab, and `closeForPhone` skips FR-27's question, which nobody may be there to answer; the phone has asked. There is no reply: the phone finds the new pane by comparing the next `workspace` with the terminals it knew.

**Closing a tab (v1.52).** `closetab {tab}` counts only while typing is unlocked and for a tab in the current workspace; it need not be viewed, as the phone's list offers it. It becomes the event `remote-close-tab`, handled by `closeTabForPhone`, also without FR-27's question.

**Files (FR-30, v1.53).** `remote_access/files.rs` lists folders, opens and creates files and keeps the tickets; `server.rs` decides when. Messages, each with a `request` number that the answer repeats, and only while typing is unlocked: `browse {place, hidden}` (`place`: `"home"`, `{pane}` or `{folder}`) → `folder {path, parent, entries, more}`; `download {path}` and `upload {folder, name, size}`, checked first for access and room, → `ticket {ticket}`; or `failed {reason}`. Then `GET /api/download/{ticket}` or `POST /api/upload/{ticket}` with the file as the body, which answers `{name}`.
- **Rules:** every file is sent as an attachment and only known image types get an image type, so nothing from the disk runs as a page of this address. Uploads use `create_new` and never follow or replace anything; `Incoming` deletes the file unless `finish` is called. Removing the phone or switching remote access off ends running transfers; locking does not. Disk work runs on blocking threads and is given up after 5 seconds, a transfer after 60 seconds without a byte.
- On the phone: `files.svelte.ts` (`Uploads`, kept by `RemotePage` so that it outlives the dialog) and `RemoteFiles`.

**Updates (v1.50).** `GET /api/me`, which the page asks before every connection, answers a paired phone with `x-page`, a hash of the page this app serves. If it differs from the first one seen, the page loads itself again instead of connecting. So messages may change between builds without support for older pages. Pages from before v1.50 have to be reloaded by hand once.

### 5.6e single_instance *(new, FR-26, ADR-0020)*

- Owns the app's session bus name, hands a second start over to the running copy, and brings the window to the front. Runs first in `run()`, before Tauri; `serve` gets the window in `setup`. Release builds only.

### 5.6f close_guard *(new, FR-27)*
- **Responsibility:** decides whether the window may close while programs run in it. The `CloseRequested` hook in `lib.rs` asks it, so every way of closing the window is covered, not only the title bar's button.
- **Flow:** `PtyManager::running_commands` names the programs (foreground process group, as in ADR-0018, or a job stopped with Ctrl+Z). If there are any, the close is prevented and the event `close-blocked` carries the names to the frontend, which answers with `answer_close`. "Yes" saves the session layout again and destroys the window.
- **Rule:** the window must stay closable if the page is dead. Another attempt two seconds or more after the question is let through; "no" resets that.
- **Closing one terminal** is decided in the frontend (`close-guard.svelte.ts`) with the command `running_commands`. If that check fails, the terminal closes.

### 5.6g program status *(new, FR-28, ADR-0021)*
- `program-status.ts` applies one OSC 7501 report to a terminal's records and picks the most urgent. Pure, no I/O.
- `stores/program-status.svelte.ts` listens in each xterm.js parser, answers the support question through the session's write queue, notifies, and drops what is over (with `running_commands`, §5.6f).
- For the phone it passes the states, never a message, to the backend (`set_program_states`), which adds them to the `workspace` message (`RemotePane::status`).

### 5.7 Frontend modules (Svelte, webview)
- **remote** *(new, FR-24)* — `src/lib/remote/` and the `/remote` route: the page the phone opens. It runs in the phone's browser, so it must not call Tauri. On the desktop side, `remote-snapshot.ts` serialises a pane and `stores/remote.svelte.ts` mirrors the backend's status.
- **project_git** *(new, FR-25)* — `project-git.ts` updates one project's branch and change mark (`appStore.projectBranches`, `dirtyProjectIds`) 800 ms after Enter in its terminal, after a finished command, and when its tab is shown. `ProjectStatus.svelte` does the passes over the list: at launch, when the projects or the open ones change, and on window focus.
- **terminal_input** *(new, FR-23)* — `terminal-input.ts`: the per-session write queue, and copying typed input to the panes `terminalStore.syncPeers` names, re-encoded for each pane's terminal modes. `TabState.syncInput` holds the switch and is deliberately left out of `snapshot()`. Telling typed input from the terminal's own replies needs xterm's internal `coreService.onUserInput`; if an upgrade moves it, nothing is copied and `terminal-input.test.ts`, which runs on the real core, fails.
- **command_notify** *(new, FR-22)* — `command-notify.ts`: decides whether a finished command deserves a notification (setting on, pane not in view), words it, and goes to the pane when it is clicked.
- **project_list_ui** — renders the project list; add/edit/delete forms; the native folder-browse dialog trigger (calls Tauri's dialog API). *Extended, FR-01 v1.14:* `+page.svelte`'s startup `onMount` (after the initial `initStore()`/`finishLoading` load) now auto-opens a terminal tab on the seeded "Home" entry when no tab is open yet — no new Tauri command. *Amended, security audit L7 (2026-09-24):* that logic now lives in `src/lib/launch.ts` (`autoOpenHomeOnLaunch`) and no longer goes through `openTerminal`/`spawn_for_project` — it opens a **plain shell** via the `openPlainTerminal` wrapper (IPC `split_pane` → `pty_manager::spawn`, no `command_runner`), because the entry is matched by name and its `setup_commands` may come from an imported file; launch must never auto-run them. A deliberate sidebar open still uses `openTerminal` and runs them. The lookup itself (`appStore.homeProject`, a new getter on the frontend `AppStore` module) is a plain name match over `allProjects`, same "not protected, not specially tracked" rule the seed itself follows (FR-01) — resolves to `null` (silent no-op, not an error) once the entry is deleted or renamed. *Fixed (debugger session, 2026-08-13):* that no-op also fired — wrongly, from the user's perspective — for any install whose data file already existed before v1.13's Home-seed shipped, since seeding never retroactively applies to an existing store (§5.1 above). `+page.svelte`'s `autoOpenHomeOnLaunch` now falls back to a new `openHomeDirTerminal`, which opens a terminal at the platform home directory directly: two new thin commands, `home_dir` (returns `AppState.home_dir` as a string — the same value the v1.13 seed already resolves at startup, just exposed read-only) and `open_home_terminal` (mirrors `open_terminal`'s event-wiring but calls `pty_manager::spawn` directly instead of `spawn_for_project`, since there's no stored `Project` here — no setup commands run). Nothing is written to the sidebar or the data file; `terminalStore.openTab(null, "Home", path)` uses the tab store's existing `projectId: string | null` support (already typed for exactly this, previously unused). *Extended v1.26 (FR-18 + design v3.7, PRD v1.27):* the sidebar also owns its own width — the resize handle's drag preview and keyboard steps live here (`Sidebar.svelte`), the clamp and the persisted value in `settings.svelte.ts`, and the 50%-of-window cap as a *display* rule computed from `window.innerWidth` on `resize` (never written back, see §5.6). The Title Bar's project-search field gains a clear control that resets both the query and the active-only filter, and folder headers/project rows gain the shared `Menu` (anchored ⋮ plus right-click context) with "Add project here" → the existing Add Project form with that folder fixed, calling the same `add_project` IPC with a destination (§5.1). All of it is existing-module work: no new module, no new command, and the only cross-module touch is the frontend store calling the settings IPC it already had.
- **layout_manager** — *Extended, FR-19 (v1.27):* gains `snapshot()` (serialises the tab/pane tree into ADR-0015's shape, including each leaf's `sessionId` so the backend can resolve live cwds) and `restore(layout)` (rebuilds tabs with fresh session ids and spawns each leaf as a plain shell through the existing `split_pane` command — never the auto-run path, FR-04; session ordinals recomputed). A debounced effect over the tree calls `save_session`, disabled until the launch decision completes. `+page.svelte`'s startup `onMount` order becomes: load settings → if `restoreSession` is on and `get_session` returns a layout, restore it **instead of** FR-01's Home auto-open; otherwise FR-01 applies unchanged. Original responsibility: owns tab/pane grid state (which panes exist, their arrangement, active tab); pure UI state, no PTY knowledge beyond session IDs. *Extended, FR-13:* also resolves "adjacent pane in direction X" (for keyboard pane-focus movement) and exposes a "split focused pane in direction X" operation callable from a keybinding as well as from drag-to-split (FR-08) — same underlying split operation, two trigger sources. *Corrected (debugger session, 2026-07-23):* "adjacent pane in direction X" is now resolved **geometrically**, using the split `sizes` fractions the pane tree already carries, rather than by entering the neighbouring subtree at its first leaf. The old i3/tmux-style pure-tree traversal picked the correct neighbouring *subtree* but then always focused that subtree's first leaf, so in any grid deeper than one split (a 2×2, the common four-pane case) it landed on a diagonal pane instead of the adjacent one, and moving left/up entered the neighbour from its far edge. Adjacency is a screen-geometry question, and the tree alone under-determines it; `sizes` is the geometry the model already has, so no new pixel-position tracking was needed. Exact-boundary ties resolve to the first/upper pane, matching tiling-WM convention. *Extended again, FR-17:* the pane title bar (`PaneNodeView.svelte`'s `pane-header`, already showing the pane's cwd) is extracted into its own `PaneTitle.svelte` — one instance per leaf, so each can independently call `get_git_branch` (→ `git_status`, §5.6a) once on mount and append the result after the path. Deliberately not a `layout_manager` state field: the branch is display-only, per-pane derived data with no bearing on tab/pane grid state itself, so it lives in the new component rather than `terminal.svelte.ts`'s store. The lookup itself is routed through `$lib/git-branch-cache` (per-cwd memoization, same module-level-singleton-plus-test-reset-hook shape as `$lib/terminal-registry`) rather than called directly, so a forced leaf remount — the same class of pane-tree restructuring `terminal-registry` exists to survive for `TerminalPane` — reuses the already-resolved value instead of repeating the IPC round-trip. *Extended again, FR-17 focus-refresh follow-up:* `PaneTitle.svelte` now also takes a `focused` prop (`child.sessionId === focusedPaneId`, the same expression `TerminalPane`'s own `focused` prop already uses) and, on every transition to focused, calls `git-branch-cache`'s new `refreshGitBranch` — a cache-*bypassing* re-fetch, distinct from `getCachedGitBranch`'s reuse-what's-cached behavior — so a `git checkout` run inside the pane is reflected the next time the user clicks back into it. A manual refresh button next to the title calls the same `refreshGitBranch` path on click, for updating without a focus round-trip. Deliberately not a poll timer or a filesystem watcher on `.git/HEAD` (both considered — see PRD FR-17's edge cases for the cost/complexity reasoning): this reuses a signal (`focused`) `layout_manager` already computes, rather than adding a new per-pane background resource.
- **terminal_view** — *v1.37 (FR-20):* `TerminalPane.svelte` loads `@xterm/addon-search` when its Find Bar opens and disposes it when the bar closes or the pane remounts, because a loaded addon re-searches after every burst of output. Match highlighting needs `allowProposedApi: true` on the `Terminal`. Colours and count text: `src/lib/terminal-find.ts`. *Amended v1.21 (debugger session 2026-09-25):* grid sizing goes through `src/lib/terminal-fit.ts`'s `fitTerminal` rather than calling `@xterm/addon-fit`'s `fit()` directly. The addon always subtracts 14px for a scrollbar (`overviewRuler?.width || 14` — a width of 0 is falsy, so it can't be disabled), which on the *alternate* screen buffer (full-screen TUIs, no scrollback, no scrollbar) left a wide strip of the pane's colour beside the TUI. `fitTerminal` is exactly `fit()` on the normal buffer and, on the alternate buffer, gives the grid that strip. *Corrected in v1.22:* the column capacity is computed from xterm's fixed **device** cell width (`_renderService.dimensions.device.cell.width`, a private field the addon itself reads, read defensively so a change surfaces as the safe fallback to `fit()`) with xterm's own rounding of the screen width (`round(cols × cell) ≤ available`, in CSS px with the cell taken as `device cell ÷ DPR`), not from `.xterm-screen`'s width ÷ columns — that width is already rounded to whole pixels, so the derived "cell" drifted with the current column count and cost a column at the boundary (two equal split panes got 104 and 105); `TerminalPane` refits on `term.buffer.onBufferChange`, through the handle's per-mount `onScreenChange`, which also switches the pane's padding (design v3.4) and waits for Svelte's `tick()` before refitting. Frontend-only; no IPC or module-boundary change. Original description: one `xterm.js` instance per *session*, rendering PTY output and forwarding keystrokes; subscribes to that session's event stream. *Extended, FR-13:* applies the selected theme preset's full xterm `Theme` object (see `theme_presets`, below) instead of a partial set of CSS-var-derived colors; looks up clipboard copy/paste combos from `keybindings` state instead of the hardcoded Ctrl+Shift+C/V. *Extended again (debugger session, perpendicular-split remount bug):* the `Terminal` instance, its scrollback, and its PTY subscriptions are no longer owned by `<TerminalPane>`'s own Svelte component lifecycle — they live in a small session-keyed registry (`$lib/terminal-registry`) that survives a forced component remount, because certain `layout_manager` tree restructurings (a cross-direction split, a drag-to-split graft) force Svelte to destroy and recreate the component even though the session itself never closed, and no `{#each}` keying strategy can prevent that (the leaf's key leaves its old block's key space entirely). Disposal is centralized to the two call sites that actually confirm a session closed (`TerminalArea.svelte`'s `handleClosePane`, `Sidebar.svelte`'s `closeSession`), never `<TerminalPane>`'s own `onDestroy`. *Extended again, FR-16:* loads `@xterm/addon-web-links` alongside the existing fit addon to detect `http(s)://` URLs in a pane's buffer; the addon's activation handler is `terminal_view`'s own, gating on `event.ctrlKey && event.button === 0` before calling `openUrl()` from `@tauri-apps/plugin-opener` — xterm.js does no modifier gating itself, so an ungated handler would hijack every plain click. No new Tauri command: opening goes through `opener:allow-open-url`, granted in `src-tauri/capabilities/default.json` with an inline scope of `https://*`/`http://*` only (originally the broader `opener:default`, narrowed by security audit L9, 2026-09-24 — it also carried `reveal-item-in-dir`, `mailto:` and `tel:`, none of which the app uses). Like Ctrl+Scroll zoom (§5.6), this is a fixed gesture, not a `keybindings` registry entry — there is no keyboard combo to rebind, only a mouse-click modifier.
  *Amended v1.24 (debugger session 2026-10-05):* every new `Terminal` gets `src/lib/terminal-wrap.ts`'s `preserveSoftWrapOnErase` before any output is written. xterm.js clears a row's soft-wrap flag on an erase that starts at column 0 (EL 0/2, ED 0, DECSEL/DECSED); zsh's line editor does exactly that after wrapping a long command, so `getSelection()` copied it as two lines. VTE (Tilix) never clears the flag on an erase; the wrapper restores the cursor row's flag to match. It reaches into xterm internals (`_core._inputHandler`, `_core.buffer`), so see §9 risk 7.
- ~~**unlock_screen** — master password entry on launch; calls `crypto` (via IPC) to unlock.~~ **Removed, ADR-0014** — no unlock step; the app opens straight to the project list. A one-time migration prompt (not a persistent screen/module) may still ask for the legacy password exactly once if the author's existing encrypted file hasn't been migrated yet — see ADR-0014.
- **notes_editor** — per-project notes view/edit, shown alongside a project's detail.
- **settings_ui** *(new, FR-13; master-password-change sub-form removed, ADR-0014)* — renders the Settings modal (theme picker, keybinding rebind list with conflict feedback, sidebar-position toggle); reads/writes through `get_settings`/`save_settings` IPC commands.
- **theme_presets** *(new, FR-13)* — static, frontend-only data module: the fixed list of named presets, each a complete xterm.js `Theme` (background, foreground, cursor, cursorAccent, full ANSI 16-color table). Owns no Rust-visible state — the backend only ever sees the selected preset's id (ADR-0009). Concrete preset values are ui-ux-designer's to define (PRD Q6).

```mermaid
graph LR
    IPC["Tauri Command Layer (IPC)"] --> project_store
    IPC --> pty_manager
    IPC --> config_sync
    IPC --> settings_store
    IPC --> session_store
    IPC --> notifier
    IPC --> remote_access
    remote_access --> pty_manager
    IPC -.->|live cwd, project ids| pty_manager
    project_store -.->|migration only, ADR-0014| crypto
    pty_manager --> command_runner
    command_runner --> project_store

    layout_manager --> IPC
    terminal_view --> terminal_input
    terminal_input --> IPC
    terminal_input --> project_git
    command_notify --> project_git
    project_git --> IPC
    project_git --> layout_manager
    terminal_view --> layout_manager
    terminal_view --> IPC
    project_list_ui --> IPC
    notes_editor --> IPC
    settings_ui --> IPC
    command_notify --> IPC
    command_notify --> layout_manager
    terminal_view --> theme_presets
```

**Dependency rule:** arrows point one way; a change that introduces a cycle is an architecture change and requires a new ADR.

> **Note on db-schema-designer applicability:** storage is a single serialized+encrypted blob (ADR-0004) plus, since FR-13, a second plain `settings.json` (ADR-0009) — neither is a relational database, so there is no ERD to draw. db-schema-designer can still be used in a light-touch way to nail down the `Project` or `Settings` struct's fields/types/validation rules if useful, but it is not required before backend-implementer starts; plain Rust struct definitions are sufficient for this project's scale (NFR-4).

## 6. Cross-cutting decisions

| Concern | Decision | Driven by | ADR |
|---|---|---|---|
| AuthN | N/A, ADR-0014 — no login/unlock step; the app opens directly | — | 0014 (supersedes 0005) |
| AuthZ | N/A — single user, no roles | — | — |
| Remote access (FR-24) | Off at every launch; loopback only, published by `tailscale serve`; each phone paired with a one-time code and confirmed on the desktop; Host and Origin checked on every request | FR-24, NFR-3 | 0019 |
| Key derivation | N/A, ADR-0014 — `crypto`'s Argon2id path survives only to decrypt a pre-existing legacy file during the one-time migration | — | 0014 (supersedes 0005) |
| Encryption at rest | Removed, ADR-0014 — the author decided the daily password friction wasn't worth the confidentiality guarantee for a single-user local tool; data is now a plain file protected only by OS filesystem permissions | — | 0014 (supersedes 0004/0005) |
| Background jobs | None needed | — | — |
| Caching | None needed (personal-scale in-memory data) | NFR-4 | — |
| File storage | Single plain file (JSON/bincode), doubles as the git-trackable/export artifact; a legacy AES-GCM-encrypted file is transparently migrated to this format the first time it's loaded post-ADR-0014 | NFR-5, NFR-6 | 0004, 0014 |
| Envelope schema evolution | Magic-byte version marker ahead of the `bincode` payload distinguishes the pre-FR-11 legacy shape, the old AES-GCM envelope, and the current plain `StoreData` shape; any older shape is auto-upgraded on load and rewritten in the current format on next save | FR-11, NFR-3 | 0011, 0014 |
| Terminal rendering | `xterm.js`, default DOM renderer (WebGL addon disabled, ADR-0006 revisit) | NFR-7 | 0006 |
| Window transparency | Window created `transparent: true` **unconditionally** in `tauri.conf.json`; the user's intensity setting drives CSS root-background alpha only, never the window flag (which is creation-time-only in Tauri 2.11 — there is no `set_transparent()`). Requires a compositing WM; degrades to opaque without one | FR-15, NFR-10, CON-6 | 0012 |
| WebKit rasterization (Linux) | `webkit_env::apply()` runs first in `run()` and sets `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1` unless the user already set it or `TERMINAL_NAVIGATOR_GPU_RASTER=1` opts out. Workaround for stale GPU tiles showing through the transparent window (ghost text from one pane inside another). `pty_manager` removes the variable from spawned shells when the app injected it | FR-15, NFR-7 | 0017 |
| Window decorations | `decorations: false` unconditionally in `tauri.conf.json`, uniformly on every platform (no macOS-idiomatic branch) — native title bar/controls are replaced by an in-app custom control set. Frontend gains explicit `core:window:allow-{minimize,toggle-maximize,close,start-resize-dragging}` capabilities — trimmed to exactly what's called; dragging uses the declarative `data-tauri-drag-region` attribute (no permission needed), and `allow-maximize`/`allow-unmaximize` aren't granted since only `toggleMaximize()` is used. Dragging/resizing, previously free from the OS, are built in the frontend (drag region + resize handles) | CON-5 | 0013 |
| Notifications | N/A | — | — |
| Logging & errors | `tracing` crate → local log file, for the author's own debugging while learning Rust | NFR-6, CON-2 | — |
| Backups | Covered by FR-07 export; no separate backup system | NFR-4 | — |
| Packaging | Tauri's built-in bundler → AppImage + `.deb` | CON-4, CON-5 | — |
| Session layout persistence (FR-19) | Separate machine-local `session.json` owned by `session_store`; frontend snapshots debounced + ~30 s refresh, backend flushes on `CloseRequested`; a pane's live cwd read from the OS via `pty_manager` (`/proc` on Linux, spawn-cwd fallback); restored panes are plain fresh shells (no auto-run); excluded from export/sync | FR-19, NFR-1, NFR-5, NFR-7 | 0015 |
| Non-sensitive settings storage | Plain `settings.json` in the same `app_data_dir()`, owned by `settings_store` — no longer a distinct "unencrypted" category once `project_store`'s own file is also plain (ADR-0014) | FR-13 | 0009 |
| Master password rotation | Removed, ADR-0014 — no master password left to rotate. The atomic-write pattern (temp file + rename) this decision introduced is retained and now applies directly to `project_store`'s plain `persist()` | — | 0014 (supersedes 0010) |

## 7. Tech stack

| Layer | Choice | Rationale |
|---|---|---|
| App shell | Tauri | User's explicit choice; produces a far lighter binary than Electron (NFR-7) with no bundled Chromium |
| Backend | Rust | Fixed by user's choice; also Tauri's native language |
| Frontend framework | Svelte | Compiles away the framework at build time — no virtual DOM, smaller bundle, lower runtime memory than React — directly serves NFR-7 with FR-08's many concurrent panes. See ADR-0002 |
| Terminal renderer | `xterm.js`, default (non-WebGL) renderer | Industry standard (VS Code, Hyper). `@xterm/addon-webgl` was tried for cheaper multi-pane CPU/memory (NFR-7) but disabled 2026-07-21 after proving it never actually paints — see ADR-0006's revisit |
| PTY | `portable-pty` (WezTerm project) | Mature, cross-platform (Linux/macOS/Windows via ConPTY), proven in production. See ADR-0003 |
| Storage | Single plain file (`bincode`/`serde_json`) | Simplest for a Rust beginner (NFR-6); pure-Rust; file itself satisfies NFR-5. See ADR-0004; encryption removed by ADR-0014 |
| Crypto | `argon2` + `aes-gcm` (RustCrypto) — migration-only, ADR-0014 | Retained solely to decrypt the author's one pre-existing legacy file on first load post-migration; slated for full removal once that's confirmed done. See ADR-0005 (superseded), ADR-0014 |
| Logging | `tracing` | Standard Rust ecosystem choice, low overhead |
| Packaging | Tauri bundler (AppImage, `.deb`) | Built in, free, no extra tooling (CON-4) |

## 8. Deployment shape

One box: the author's own Linux machine, running the AppImage or `.deb` package Tauri's bundler produces. No server, no cloud infra, no CI/CD requirement for the app to function.

**At 10× load** (many more projects, or much larger notes per project): the single-encrypted-file approach still holds — NFR-4 caps realistic scale at "hundreds of projects," well within what an in-memory struct + serialize-on-write can handle instantly. If that ceiling is ever genuinely exceeded, the only module that needs to change is `project_store` (swap its persistence backend to SQLite) — no other module is coupled to the storage format, by design (§5.1).

## 9. Risks & open questions

1. **Compounding first-Rust-project risk.** PTY handling, multi-pane multiplexing (FR-08), and encryption are each individually nontrivial for a first Rust/Tauri project; doing all three at once risks stalling momentum. *Mitigation:* no architectural blocker — implement incrementally (single-tab/single-pane first, then tabs, then split-panes) since CON-1/CON-3 impose no deadline. Revisit if the author reports being stuck for multiple sessions on any one module.
2. **WebGL renderer availability.** ~~`@xterm/addon-webgl` requires a working WebGL context in the webview...~~ **Resolved 2026-07-21 (ADR-0006 revisit):** the risk materialized, but not as originally framed — WebGL context creation succeeded (no errors, not lost), yet the addon never issued a single visible draw call, confirmed via `gl.readPixels()` on the framebuffer. Not a context-availability problem the `try/catch` fallback could catch. Disabled app-wide; xterm.js's default renderer is now the only path. Revisit only once a newer `@xterm/addon-webgl` release is confirmed (by the same read-pixels method, not just absence of console errors) to actually paint.
3. **Import replace-only (ADR-0008) may feel limiting later** if the author wants to merge project lists from two devices rather than fully replace. *Revisit if:* this friction is actually felt in practice — add merge logic as a next-iteration feature at that point, not before.
4. **Windows/macOS support (CON-5, optional)** is not blocked by any decision here — `portable-pty` and Tauri both support all three OSes — but has not been tested. *Revisit when/if the author actually wants to run on those platforms.*
5. **One-time migration off the encrypted format (ADR-0014).** The migration path (decrypt the author's one existing legacy file, rewrite as plain, never touch `crypto` again after that) is new code exercised against the author's real, only copy of their project data. *Mitigation:* write-to-temp-then-atomic-rename (the same pattern ADR-0010 already established), and don't delete/overwrite the original encrypted bytes until the new plain file is confirmed written. *Revisit:* once the author confirms migration succeeded, delete the migration code, the `crypto` module, and the `argon2`/`aes-gcm`/`subtle` dependencies outright — see ADR-0014's "explicitly deferred" note. Also flag `security-auditor` for a fresh pass: this removes a control (encryption at rest) that `docs/security/audit-2026-07-20.md` previously verified sound, so the trust-boundary section of that audit is now stale and needs re-evaluation, not just a note.
6. **User-rebound keybindings colliding with OS/webview-native commands (FR-13).** The clipboard shortcut bug fixed 2026-07-20 (`TerminalPane.svelte`'s Ctrl+Shift+V silently double-firing because the browser/webview's own native paste action wasn't suppressed) is one instance of a general class: once users can rebind shortcuts to arbitrary combinations, any combo the OS/WebKitGTK treats as a native command is a similar risk, not just the one already fixed. *Mitigation:* design-implementer/backend-implementer should call `event.preventDefault()` for every custom-handled combo (not just the two already covered), and ui-ux-designer should consider warning the user in the rebind UI if a chosen combo is a common OS-reserved one. No architectural blocker — this is an implementation-discipline risk, not a structural one.
7. **`terminal-wrap.ts` depends on xterm.js private internals (v1.24).** The soft-wrap fix wraps `_core._inputHandler.eraseInLine`/`eraseInDisplay` and writes `isWrapped` on internal buffer lines — none of it public API. If an `@xterm/xterm` upgrade moves them, the fix installs nothing (a `console.warn`, stock copy behaviour), it does not break the terminal. *Mitigation:* `terminal-wrap.test.ts` runs against the real core via `@xterm/headless`, which must be bumped in lockstep with `@xterm/xterm` (a test fails if the installed versions differ); its control test also fails if upstream starts keeping the flag itself, which is the signal to delete the workaround.
8. **Live-cwd resolution is OS-specific (FR-19, ADR-0015).** `pty_manager::live_cwd` reads `/proc/<pid>/cwd`, so on non-Linux builds (CON-5, untested) restore degrades to each pane's *spawn* cwd rather than its last `cd`. Also: a `cd` raises no layout event, so a crash loses cwd changes since the last ~30 s refresh. *Revisit when:* macOS/Windows are actually used, or if the refresh interval proves too coarse.

## 10. Instructions for AI agents

You are working within this architecture. Follow these rules:

1. **Source-of-truth order:** `adr/` (rationale) → this file (structure) → downstream docs for their own domains. On conflict, report it; don't silently pick.
2. **Respect module boundaries.** Code for one module never reaches into another module's entities directly (e.g., frontend `terminal_view` never reads `project_store` data except through the IPC layer; `pty_manager` never persists data itself — that's `project_store`'s job). New cross-module dependencies require updating §5 + an ADR.
3. **Entity ownership is exclusive.** Only `project_store` reads/writes `Project` and `Folder`; only `pty_manager` creates/destroys `PtySession`; only `session_store` reads/writes `SessionLayout`; only `settings_store` reads/writes `Settings` (theme/keybindings/sidebar position) — it has no `crypto` dependency and must stay that way.
4. **Cross-cutting concerns use §6's decisions** — never introduce a second storage format, crypto scheme, or terminal-rendering approach without a new ADR.
5. **Uncovered cases:** follow the nearest decision's pattern, flag as "unspecified — architecture review needed" in your summary.
6. **Do not modify this package** unless explicitly asked; propose changes as draft ADRs instead.
7. **db-schema-designer is optional here** (see §5 note) — do not force a relational schema onto a single-file store; only invoke it if the `Project` data model grows complex enough to warrant it.
8. **api-designer does not apply** — there is no REST/GraphQL API; the module contract in §5 plus Tauri command signatures (defined during backend-implementer's work) is the equivalent contract.

## 11. Changelog

Older entries: [`docs/archive/changelog.md`](../archive/changelog.md). Keep about the five newest here.

| Version | Date | Change |
|---|---|---|
| 1.53 | 2026-12-29 | FR-30: folders, downloads and uploads in `remote_access` (§5.6d). |
| 1.52 | 2026-12-29 | `closetab` from the phone (§5.6d). |
| 1.51 | 2026-12-29 | `split` and `close` from the phone (§5.6d). |
| 1.50 | 2026-12-29 | `x-page` on `/api/me`: an open page notices an updated app (§5.6d). |
| 1.49 | 2026-12-29 | FR-29: several viewed terminals, projects and `start` in `remote_access` (§5.6d). |
| 1.48 | 2026-12-29 | FR-28 on the phone: command `set_program_states`, optional field `status` per pane in the `workspace` message. |
