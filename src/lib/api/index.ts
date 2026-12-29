// Typed wrappers around the Tauri IPC commands defined in
// src-tauri/src/commands/mod.rs. This is the app's only file that calls
// `invoke` directly — everything else imports from here.
import { invoke } from "@tauri-apps/api/core";

export interface ProjectDto {
	id: string;
	name: string;
	path: string;
	setupCommands: string[];
	notes: string;
}

export interface ProjectInput {
	name: string;
	path: string;
	setupCommands: string[];
	notes: string;
}

/** FR-11 (ADR-0011): a folder's ordered members — order is display position,
 * same as the top-level `SidebarEntryDto[]` array itself. */
export interface FolderDto {
	id: string;
	name: string;
	members: ProjectDto[];
}

/** FR-11: the sidebar's top-level tree, replacing the pre-FR-11 flat
 * `ProjectDto[]` — discriminated by `type` so folders and ungrouped projects
 * can interleave in one array. */
export type SidebarEntryDto = ({ type: "project" } & ProjectDto) | ({ type: "folder" } & FolderDto);

/** FR-11: where `moveProject` sends a project — mirrors the Rust
 * `MoveDestination` enum. */
export type MoveDestinationDto = { type: "topLevel" } | { type: "folder"; folderId: string };

export interface AppError {
	kind: string;
	message: string;
}

export function isAppError(e: unknown): e is AppError {
	return typeof e === "object" && e !== null && "kind" in e && "message" in e;
}

/** Extracts a human-readable message whether `e` is an AppError or something else. */
export function errorMessage(e: unknown): string {
	if (isAppError(e)) return e.message;
	if (e instanceof Error) return e.message;
	return String(e);
}

/** ADR-0014: called once on startup. Resolves directly (no password) unless
 * the data file is still in the pre-ADR-0014 encrypted format, in which case
 * the promise rejects with an `AppError` whose `kind` is `"needs_migration"`
 * — the caller should then prompt for the legacy master password once and
 * call `migrateAndLoad`. */
export function initStore(): Promise<SidebarEntryDto[]> {
	return invoke("init_store");
}

/** ADR-0014: one-time migration off the pre-ADR-0014 encrypted format, only
 * ever called after `initStore` rejects with `kind: "needs_migration"`.
 * Never asked again afterward. */
export function migrateAndLoad(legacyPassword: string): Promise<SidebarEntryDto[]> {
	return invoke("migrate_and_load", { legacyPassword });
}

/** FR-11: renamed from `list_projects` on the Rust side — the sidebar tree
 * now includes folders, not just a flat project list. */
export function listSidebarEntries(): Promise<SidebarEntryDto[]> {
	return invoke("list_sidebar_entries");
}

export function addProject(
	input: ProjectInput,
	destination?: MoveDestinationDto | null,
): Promise<ProjectDto> {
	// FR-11 "Add project here" (design v3.7): the destination is optional and
	// sent explicitly as `null` for the plain Add Project form — mirroring
	// `moveProject`'s payload shape rather than inventing a second one.
	return invoke("add_project", { input, destination: destination ?? null });
}

export function updateProject(id: string, input: ProjectInput): Promise<ProjectDto> {
	return invoke("update_project", { id, input });
}

export function deleteProject(id: string): Promise<void> {
	return invoke("delete_project", { id });
}

/** FR-11 "drop onto a row's merge band": creates a new folder or joins an
 * existing one depending on what `targetId` currently is — the backend
 * resolves which case applies (see `merge_or_join`'s own doc comment in
 * project_store); the frontend always calls this for any merge-band drop. */
export function mergeProjects(draggedId: string, targetId: string): Promise<FolderDto> {
	return invoke("merge_projects", { draggedId, targetId });
}

/** FR-11 "drop onto a reorder band, or move between folders/top level": one
 * primitive for both — reordering-in-place and moving-to-a-different-list are
 * the same operation with a different `destination`/`index`. */
export function moveProject(projectId: string, destination: MoveDestinationDto, index: number): Promise<void> {
	return invoke("move_project", { projectId, destination, index });
}

/** FR-11: repositions a folder header within the sidebar's top level. */
export function reorderFolder(folderId: string, index: number): Promise<void> {
	return invoke("reorder_folder", { folderId, index });
}

/** FR-11: renames a folder. Returns the name actually saved — a
 * blank/whitespace-only `name` silently reverts server-side to the previous
 * name, so callers should use the returned value rather than assume their
 * own input was applied verbatim. */
export function renameFolder(folderId: string, name: string): Promise<string> {
	return invoke("rename_folder", { folderId, name });
}

export function openTerminal(projectId: string, sessionId: string): Promise<void> {
	return invoke("open_terminal", { projectId, sessionId });
}

/** FR-01 launch-auto-open fallback: the platform home directory, or `null`
 * if it couldn't be resolved. Used when no "Home" project exists in the
 * sidebar to fall back to (installs whose data file predates FR-01's
 * seeding never get one). */
export function homeDir(): Promise<string | null> {
	return invoke("home_dir");
}

/** Opens a terminal at the platform home directory directly, bypassing the
 * project store — the FR-01 fallback counterpart to `openTerminal` for when
 * there's no "Home" project to open instead. */
export function openHomeTerminal(sessionId: string): Promise<void> {
	return invoke("open_home_terminal", { sessionId });
}

export function splitPane(sessionId: string, cwd: string): Promise<void> {
	return invoke("split_pane", { sessionId, cwd });
}

/** Tells the backend this session's output and exit listeners are registered,
 * so it can release the output it held back (and stream live from then on).
 * Without it, whatever a program printed before the pane's `listen()` calls
 * resolved would be lost — see `pty_manager`'s `OutputGate`. Idempotent; safe
 * to call before the session exists (the backend remembers it). */
export function attachTerminal(sessionId: string): Promise<void> {
	return invoke("attach_terminal", { sessionId });
}

/** Spawns a plain shell at `cwd` — no project lookup, no setup commands.
 * Same IPC command as `splitPane` (`split_pane`: "a plain shell at this
 * working directory"); a separate name so call sites that need the
 * *no-setup-commands* guarantee (the FR-01 launch auto-open, security audit
 * 2026-09-24 L7) say so explicitly instead of borrowing "split" wording. */
export function openPlainTerminal(sessionId: string, cwd: string): Promise<void> {
	return invoke("split_pane", { sessionId, cwd });
}

export function writeTerminal(sessionId: string, data: string): Promise<void> {
	return invoke("write_terminal", { sessionId, data });
}

export function resizeTerminal(sessionId: string, rows: number, cols: number): Promise<void> {
	return invoke("resize_terminal", { sessionId, rows, cols });
}

export function closeTerminal(sessionId: string): Promise<void> {
	return invoke("close_terminal", { sessionId });
}

/** FR-27: names of the programs running in these terminals, one per terminal;
 *  terminals showing a prompt are left out. */
export function runningCommands(sessionIds: string[]): Promise<string[]> {
	return invoke("running_commands", { sessionIds });
}

/** FR-28: what the programs say they are doing, by session, for the phone. */
export function setProgramStates(states: Record<string, string>): Promise<void> {
	return invoke("set_program_states", { states });
}

/** FR-27: the user's answer to the backend's `close-blocked` event. */
export function answerClose(close: boolean): Promise<void> {
	return invoke("answer_close", { close });
}

export function exportConfig(destination: string): Promise<void> {
	return invoke("export_config", { destination });
}

export function importConfig(source: string): Promise<SidebarEntryDto[]> {
	return invoke("import_config", { source });
}

/** FR-01 edge case: a project's path may have moved/been deleted since it
 * was added. Read-only check, no side effects. */
export function pathExists(path: string): Promise<boolean> {
	return invoke("path_exists", { path });
}

/** FR-17: `path`'s current git branch (or a detached-HEAD short hash),
 * for display in a pane's title. `null` when `path` isn't inside a git
 * repository — not an error. */
export function getGitBranch(path: string): Promise<string | null> {
	return invoke("get_git_branch", { path });
}

/** Whether `path`'s git work tree has uncommitted changes to tracked files.
 * `null` = unknown (not a repo, git missing, timed out) — never "clean". */
export function getGitDirty(path: string): Promise<boolean | null> {
	return invoke("get_git_dirty", { path });
}

export type SidebarPosition = "left" | "right";

/** design.md §4.1a (v2.5) — app-chrome appearance, distinct from
 * `themePreset` (terminal content colors only, §4.5). "system" is resolved
 * to "dark"/"light" by the frontend via `matchMedia`; the backend only
 * persists the raw preference. */
export type ThemeMode = "dark" | "light" | "system";

export interface SettingsDto {
	themePreset: string;
	keybindings: Record<string, string>;
	sidebarPosition: SidebarPosition;
	/** FR-18 (design v3.7) — the user-resizable sidebar's width in integer px.
	 *  Clamped to `sidebar.svelte.ts`'s range on the frontend and in
	 *  settings_store on both read and write. */
	sidebarWidth: number;
	/** FR-14 glass intensity, 0..1 (0 = fully opaque). Range is enforced
	 *  backend-side too — see settings_store::validate. */
	glassIntensity: number;
	/** FR-15 window transparency, 0..1 (0 = fully opaque). Separate from
	 *  glassIntensity by design (ADR-0012): glass is panel-over-panel inside
	 *  the app, this is the whole app over the desktop. */
	windowTransparency: number;
	/** design.md §4.1a (v2.5). Defaults to "dark" server-side for settings
	 * files written before this field existed. */
	themeMode: ThemeMode;
	/** FR-11 (components.md "Sidebar Folder") — per-folder expand/collapse
	 *  state, keyed by folder id. A folder id absent from this map renders
	 *  expanded, the default state per components.md's Anatomy table. */
	folderExpanded: Record<string, boolean>;
	/** FR-19 — "Restore previous session on launch". Defaults to on
	 *  server-side for settings files written before this field existed. */
	restoreSession: boolean;
	/** FR-21 — lines of scrollback each terminal keeps. settings_store
	 *  replaces any value Settings does not offer with the default. */
	scrollbackLines: number;
	/** FR-22 — notify when a long command finishes out of sight. */
	notifyCommandFinished: boolean;
}

/** FR-19 (ADR-0015) — the workspace layout, as sent to / read from
 *  `session_store`. Mirrors `session_store::SessionLayout`. */
export interface SessionLeafDto {
	type: "leaf";
	cwd: string;
	/** Runtime id, present only in a snapshot being *saved*, so the backend
	 *  can look up the pane's live cwd. Never present in a loaded layout. */
	sessionId?: string;
}
export interface SessionSplitDto {
	type: "split";
	direction: "row" | "column";
	sizes: number[];
	children: SessionPaneDto[];
}
export type SessionPaneDto = SessionLeafDto | SessionSplitDto;
export interface SessionTabDto {
	id: string;
	projectId: string | null;
	projectName: string;
	/** Index among the tab's leaves, depth-first. */
	focusedLeaf: number;
	root: SessionPaneDto;
}
export interface SessionLayoutDto {
	version: number;
	activeTabId: string | null;
	tabs: SessionTabDto[];
}

/** FR-19 — the previous session's layout, already validated backend-side
 *  (missing dirs → home, deleted projects → null), or `null` if there is
 *  nothing usable. Needs the project store to be loaded. */
export function getSession(): Promise<SessionLayoutDto | null> {
	return invoke("get_session");
}

export function saveSession(layout: SessionLayoutDto): Promise<void> {
	return invoke("save_session", { layout });
}

/** FR-13 — readable/writable independently of `initStore`/`migrateAndLoad`
 * (ADR-0009), callable before the project store has finished loading. */
export function getSettings(): Promise<SettingsDto> {
	return invoke("get_settings");
}

export function saveSettings(settings: SettingsDto): Promise<SettingsDto> {
	return invoke("save_settings", { settings });
}

/** FR-22 — a desktop notification about one pane. Clicking it raises the window
 *  and emits `notification-activated` with the session id. */
export function showNotification(sessionId: string, title: string, body: string): Promise<void> {
	return invoke("show_notification", { sessionId, title, body });
}

// FR-24: remote access from a phone (ADR-0019).

export interface RemoteDeviceDto {
	id: string;
	name: string;
	pairedAt: string;
	connected: boolean;
}

export interface RemoteStatusDto {
	enabled: boolean;
	/** Why it switched itself off. */
	problem: string | null;
	devices: RemoteDeviceDto[];
	/** A phone waiting for the user to allow it. */
	request: { id: string; name: string } | null;
	/** Refused pairing attempts since the last QR code was shown. */
	refused: number;
}

/** `path` is SVG path data in a square of `size` units. */
export interface PairingOfferDto {
	url: string;
	size: number;
	path: string;
	seconds: number;
}

export function remoteStatus(): Promise<RemoteStatusDto> {
	return invoke("remote_status");
}

export function remoteStart(): Promise<void> {
	return invoke("remote_start");
}

export function remoteStop(): Promise<void> {
	return invoke("remote_stop");
}

export function remoteOfferPairing(): Promise<PairingOfferDto> {
	return invoke("remote_offer_pairing");
}

export function remoteCancelPairing(): Promise<void> {
	return invoke("remote_cancel_pairing");
}

export function remoteAnswerPairing(id: string, accept: boolean): Promise<void> {
	return invoke("remote_answer_pairing", { id, accept });
}

export function remoteRemoveDevice(id: string): Promise<void> {
	return invoke("remote_remove_device", { id });
}

export function remoteDeliverSnapshot(
	requestId: string,
	snapshot: { data: string; rows: number; cols: number; seq: number },
): Promise<void> {
	return invoke("remote_deliver_snapshot", { requestId, ...snapshot });
}
