//! Tauri IPC entry points. Thin by design (architecture.md §10, rule 2):
//! each command only shapes DTOs and delegates to `project_store` — no
//! business logic lives here.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::close_guard::{CloseGuard, BLOCKED_EVENT};
use crate::config_sync;
use crate::error::AppError;
use crate::notifier::Notifier;
use crate::project_store::{Folder, MoveDestination, Project, ProjectInput, ProjectStore, SidebarEntry};
use crate::pty_manager::{PtyManager, Viewer};
use crate::remote_access::{
    Asset, PairingOffer, Place, RemoteAccess, RemoteHost, RemoteLayout, RemotePane, RemoteProject, RemoteTab, RemoteWorkspace, Snapshot, Status,
};
use crate::session_store::{self, PaneLayout, SessionLayout, TabLayout};
use crate::settings_store::{self, Settings, SidebarPosition, ThemeMode};

/// Shared app state: `None` until `init_store`/`migrate_and_load` populates
/// it on startup (ADR-0014 — no more lock/unlock state; this is a startup
/// ordering detail, not a security gate). `data_file` and `home_dir` are
/// resolved once at startup (see lib.rs). `pty_manager` needs no such state
/// — terminal sessions are runtime-only (architecture.md §5.3) and
/// independent of whether the project store has loaded. `settings_file` is
/// deliberately outside `store`'s lifecycle (ADR-0009) — settings commands
/// never check `store`.
pub struct AppState {
    pub store: Mutex<Option<ProjectStore>>,
    pub data_file: PathBuf,
    pub settings_file: PathBuf,
    /// Seeds a fresh (first-run) store with a "Home" project — see
    /// `ProjectStore::load`. `None` if the platform's home directory
    /// couldn't be resolved; a fresh store then just starts empty, same as
    /// before this existed.
    pub home_dir: Option<PathBuf>,
    pub pty_manager: PtyManager,
    /// FR-19 (ADR-0015): where the machine-local session layout lives, and
    /// the latest snapshot the frontend sent — kept in memory so the window
    /// close hook can flush it (re-resolving live cwds) without the frontend.
    /// Also the lock that serialises writes to the file.
    pub session_file: PathBuf,
    pub session_latest: Mutex<Option<SessionLayout>>,
    /// FR-28: what the program in each terminal says it is doing, by session
    /// id, for the phone. Terminals without such a program are not in it.
    pub program_states: Mutex<HashMap<String, String>>,
}

fn parse_uuid(raw: &str) -> Result<Uuid, AppError> {
    Uuid::parse_str(raw).map_err(|_| AppError { kind: "invalid_input", message: "Invalid id".to_string() })
}

/// Every pane's PTY output is emitted on its own event name, so the frontend's
/// `terminal_view` for that pane only ever hears its own session (architecture.md §5.6).
fn output_event_name(session_id: Uuid) -> String {
    format!("pty://output/{session_id}")
}

/// Fired once, with no payload, when the shell's end of the pty closes on its
/// own (the user typed `exit`, the shell crashed, etc.) — the frontend reacts
/// exactly as it would to the user clicking a pane's own "Close pane" button,
/// since `pty_manager` never removes the session or kills the (already-dead)
/// child by itself (see `PtyManager::spawn`'s doc comment).
fn exit_event_name(session_id: Uuid) -> String {
    format!("pty://exit/{session_id}")
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDto {
    pub id: String,
    pub name: String,
    pub path: String,
    pub setup_commands: Vec<String>,
    pub notes: String,
}

impl From<&Project> for ProjectDto {
    fn from(p: &Project) -> Self {
        Self {
            id: p.id.to_string(),
            name: p.name.clone(),
            path: p.path.to_string_lossy().to_string(),
            setup_commands: p.setup_commands.clone(),
            notes: p.notes.clone(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInputDto {
    pub name: String,
    pub path: String,
    pub setup_commands: Vec<String>,
    pub notes: String,
}

impl From<ProjectInputDto> for ProjectInput {
    fn from(dto: ProjectInputDto) -> Self {
        Self {
            name: dto.name,
            path: PathBuf::from(dto.path),
            setup_commands: dto.setup_commands,
            notes: dto.notes,
        }
    }
}

/// FR-11 (ADR-0011): a folder's ordered members, DTO-shaped the same way
/// `ProjectDto` already is (never serialize domain structs directly across
/// the IPC boundary — see `ProjectDto`'s own precedent).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderDto {
    pub id: String,
    pub name: String,
    pub members: Vec<ProjectDto>,
}

impl From<&Folder> for FolderDto {
    fn from(f: &Folder) -> Self {
        Self {
            id: f.id.to_string(),
            name: f.name.clone(),
            members: f.members.iter().map(ProjectDto::from).collect(),
        }
    }
}

/// FR-11: the sidebar's top-level tree, replacing the pre-FR-11 flat
/// `Vec<ProjectDto>` — internally tagged so the frontend can discriminate
/// `{"type": "project", ...}` from `{"type": "folder", ...}` without a
/// separate wrapper shape.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SidebarEntryDto {
    Project(ProjectDto),
    Folder(FolderDto),
}

impl From<&SidebarEntry> for SidebarEntryDto {
    fn from(entry: &SidebarEntry) -> Self {
        match entry {
            SidebarEntry::Project(p) => SidebarEntryDto::Project(p.into()),
            SidebarEntry::Folder(f) => SidebarEntryDto::Folder(f.into()),
        }
    }
}

/// FR-11: where `move_project` sends a project — mirrors
/// `project_store::MoveDestination`, translated from a raw `folderId` string
/// (fallible — must be parsed) rather than deriving `Deserialize` on the
/// domain type directly, same reasoning as every other *Dto in this file.
///
/// `rename_all_fields` is load-bearing and NOT redundant with `rename_all`:
/// on an enum, `rename_all` renames variants only — a struct variant's own
/// fields keep their Rust snake_case unless `rename_all_fields` says
/// otherwise. Tauri camel→snake-cases top-level command arguments only, so
/// nothing else would have bridged `folderId` → `folder_id`. Omitting it
/// broke every project-into-folder drop (regression test below).
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum MoveDestinationDto {
    TopLevel,
    Folder { folder_id: String },
}

/// FR-13 — the non-sensitive preferences DTO. Same shape as `Settings`
/// (settings_store has no internal fields to hide), kept as a distinct DTO
/// anyway to match this project's existing convention of never serializing
/// domain structs directly across the IPC boundary.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsDto {
    pub theme_preset: String,
    pub keybindings: std::collections::HashMap<String, String>,
    pub sidebar_position: SidebarPosition,
    /// FR-18 — see `settings_store::Settings::sidebar_width`. `default` here
    /// too, so a frontend that predates this field still round-trips.
    #[serde(default = "crate::settings_store::default_sidebar_width")]
    pub sidebar_width: u32,
    /// FR-14 — see `settings_store::Settings::glass_intensity`. `default`
    /// here too, so a frontend that predates this field still round-trips.
    #[serde(default)]
    pub glass_intensity: f32,
    /// FR-15 — see `settings_store::Settings::window_transparency`.
    #[serde(default)]
    pub window_transparency: f32,
    /// design.md §4.1a (v2.5) — see `settings_store::Settings::theme_mode`.
    #[serde(default)]
    pub theme_mode: ThemeMode,
    /// FR-11 — see `settings_store::Settings::folder_expanded`. `default`
    /// here too, so a frontend that predates this field still round-trips.
    #[serde(default)]
    pub folder_expanded: std::collections::HashMap<String, bool>,
    /// FR-19 — see `settings_store::Settings::restore_session`. Default on,
    /// so a frontend that predates this field doesn't switch restore off by
    /// round-tripping a missing key as `false`.
    #[serde(default = "crate::settings_store::default_restore_session")]
    pub restore_session: bool,
    /// FR-21 — see `settings_store::Settings::scrollback_lines`.
    #[serde(default = "crate::settings_store::default_scrollback_lines")]
    pub scrollback_lines: u32,
    /// FR-22 — see `settings_store::Settings::notify_command_finished`.
    #[serde(default = "crate::settings_store::default_notify_command_finished")]
    pub notify_command_finished: bool,
}

impl From<Settings> for SettingsDto {
    fn from(s: Settings) -> Self {
        Self {
            theme_preset: s.theme_preset,
            keybindings: s.keybindings,
            sidebar_position: s.sidebar_position,
            sidebar_width: s.sidebar_width,
            glass_intensity: s.glass_intensity,
            window_transparency: s.window_transparency,
            theme_mode: s.theme_mode,
            folder_expanded: s.folder_expanded,
            restore_session: s.restore_session,
            scrollback_lines: s.scrollback_lines,
            notify_command_finished: s.notify_command_finished,
        }
    }
}

impl From<SettingsDto> for Settings {
    fn from(dto: SettingsDto) -> Self {
        Self {
            theme_preset: dto.theme_preset,
            keybindings: dto.keybindings,
            sidebar_position: dto.sidebar_position,
            sidebar_width: dto.sidebar_width,
            glass_intensity: dto.glass_intensity,
            window_transparency: dto.window_transparency,
            theme_mode: dto.theme_mode,
            folder_expanded: dto.folder_expanded,
            restore_session: dto.restore_session,
            scrollback_lines: dto.scrollback_lines,
            notify_command_finished: dto.notify_command_finished,
        }
    }
}

/// Called once on startup (ADR-0014). If the data file is missing or already
/// in the current plain format, this loads it directly — no password is
/// ever asked. If it's still in the pre-ADR-0014 encrypted format, this
/// returns a `needs_migration` error instead of loading anything; the
/// frontend should then show a one-time password prompt and call
/// `migrate_and_load`.
#[tauri::command]
pub fn init_store(state: State<AppState>) -> Result<Vec<SidebarEntryDto>, AppError> {
    let store = ProjectStore::load(state.data_file.clone(), state.home_dir.clone())?;
    let entries = store.entries().iter().map(SidebarEntryDto::from).collect();
    *state.store.lock().unwrap() = Some(store);
    Ok(entries)
}

/// One-time migration off the pre-ADR-0014 encrypted format (called only
/// after `init_store` returns a `needs_migration` error): decrypts the
/// existing data file with the legacy master password, immediately
/// re-persists it as plain, and loads it into app state. Never called
/// again after that — the next `init_store` call takes the plain-format
/// path directly.
#[tauri::command]
pub fn migrate_and_load(legacy_password: String, state: State<AppState>) -> Result<Vec<SidebarEntryDto>, AppError> {
    let mut store = ProjectStore::migrate_from_legacy(state.data_file.clone(), &legacy_password)?;
    // The migrated file is by definition pre-ADR-0014 — it predates the
    // Home-seed too — so give it the "Home" entry `init_store` would have.
    store.ensure_home_entry(state.home_dir.clone())?;
    let entries = store.entries().iter().map(SidebarEntryDto::from).collect();
    *state.store.lock().unwrap() = Some(store);
    Ok(entries)
}

/// FR-11: renamed from `list_projects` — the sidebar tree now includes
/// folders, not just a flat project list, so `list_projects` would
/// undersell what this returns.
#[tauri::command]
pub fn list_sidebar_entries(state: State<AppState>) -> Result<Vec<SidebarEntryDto>, AppError> {
    let guard = state.store.lock().unwrap();
    let store = guard.as_ref().ok_or_else(AppError::not_ready)?;
    Ok(store.entries().iter().map(SidebarEntryDto::from).collect())
}

#[tauri::command]
pub fn add_project(
    input: ProjectInputDto,
    destination: Option<MoveDestinationDto>,
    state: State<AppState>,
) -> Result<ProjectDto, AppError> {
    // FR-11 "Add project here" (design v3.7) — the same destination shape
    // `move_project` already takes; `None` is the plain Add Project form.
    let destination = match destination {
        Some(MoveDestinationDto::TopLevel) | None => MoveDestination::TopLevel,
        Some(MoveDestinationDto::Folder { folder_id }) => {
            MoveDestination::Folder(parse_uuid(&folder_id)?)
        }
    };
    let mut guard = state.store.lock().unwrap();
    let store = guard.as_mut().ok_or_else(AppError::not_ready)?;
    let project = store.add_to(input.into(), destination)?;
    Ok((&project).into())
}

#[tauri::command]
pub fn update_project(
    id: String,
    input: ProjectInputDto,
    state: State<AppState>,
) -> Result<ProjectDto, AppError> {
    let id = parse_uuid(&id)?;
    let mut guard = state.store.lock().unwrap();
    let store = guard.as_mut().ok_or_else(AppError::not_ready)?;
    let project = store.update(id, input.into())?;
    Ok((&project).into())
}

#[tauri::command]
pub fn delete_project(id: String, state: State<AppState>) -> Result<(), AppError> {
    let id = parse_uuid(&id)?;
    let mut guard = state.store.lock().unwrap();
    let store = guard.as_mut().ok_or_else(AppError::not_ready)?;
    store.delete(id)?;
    Ok(())
}

/// FR-11 "drop onto a row's merge band": creates a new folder or joins an
/// existing one, per `ProjectStore::merge_or_join`'s own doc comment for
/// exactly which case applies. Returns the resulting folder so the frontend
/// can render/auto-expand it without a separate round trip.
#[tauri::command]
pub fn merge_projects(
    dragged_id: String,
    target_id: String,
    state: State<AppState>,
) -> Result<FolderDto, AppError> {
    let dragged_id = parse_uuid(&dragged_id)?;
    let target_id = parse_uuid(&target_id)?;
    let mut guard = state.store.lock().unwrap();
    let store = guard.as_mut().ok_or_else(AppError::not_ready)?;
    let folder_id = store.merge_or_join(dragged_id, target_id)?;
    let folder = store
        .entries()
        .iter()
        .find_map(|e| match e {
            SidebarEntry::Folder(f) if f.id == folder_id => Some(f),
            _ => None,
        })
        .expect("merge_or_join returns the id of a folder it just created or joined");
    Ok(folder.into())
}

/// FR-11 "drop onto a reorder band, or move between folders/top level":
/// relocates a project to `destination` at `index` — see
/// `ProjectStore::move_project`'s own doc comment.
#[tauri::command]
pub fn move_project(
    project_id: String,
    destination: MoveDestinationDto,
    index: usize,
    state: State<AppState>,
) -> Result<(), AppError> {
    let project_id = parse_uuid(&project_id)?;
    let destination = match destination {
        MoveDestinationDto::TopLevel => MoveDestination::TopLevel,
        MoveDestinationDto::Folder { folder_id } => MoveDestination::Folder(parse_uuid(&folder_id)?),
    };
    let mut guard = state.store.lock().unwrap();
    let store = guard.as_mut().ok_or_else(AppError::not_ready)?;
    store.move_project(project_id, destination, index)?;
    Ok(())
}

/// FR-11: repositions a folder header within the sidebar's top level.
#[tauri::command]
pub fn reorder_folder(folder_id: String, index: usize, state: State<AppState>) -> Result<(), AppError> {
    let folder_id = parse_uuid(&folder_id)?;
    let mut guard = state.store.lock().unwrap();
    let store = guard.as_mut().ok_or_else(AppError::not_ready)?;
    store.reorder_folder(folder_id, index)?;
    Ok(())
}

/// FR-11: renames a folder. Returns the name actually saved — a
/// blank/whitespace-only `name` silently reverts to the previous name
/// (`ProjectStore::rename_folder`'s own doc comment), so the frontend can
/// tell that happened instead of assuming its own input was applied verbatim.
#[tauri::command]
pub fn rename_folder(folder_id: String, name: String, state: State<AppState>) -> Result<String, AppError> {
    let folder_id = parse_uuid(&folder_id)?;
    let mut guard = state.store.lock().unwrap();
    let store = guard.as_mut().ok_or_else(AppError::not_ready)?;
    Ok(store.rename_folder(folder_id, name)?)
}

/// Opens a new terminal pane at `project_id`'s path and runs its setup
/// commands (FR-03, FR-04). `session_id` is generated by the frontend when
/// the pane is created (ADR-0007) — one pane maps 1:1 to one PTY session.
#[tauri::command]
pub fn open_terminal(
    app: AppHandle,
    project_id: String,
    session_id: String,
    state: State<AppState>,
) -> Result<(), AppError> {
    let project_id = parse_uuid(&project_id)?;
    let session_id = parse_uuid(&session_id)?;

    let guard = state.store.lock().unwrap();
    let store = guard.as_ref().ok_or_else(AppError::not_ready)?;
    let project = store
        .find_project(project_id)
        .ok_or_else(|| AppError { kind: "not_found", message: "Project not found".to_string() })?;

    let event_name = output_event_name(session_id);
    let exit_event_name = exit_event_name(session_id);
    let exit_app = app.clone();
    state
        .pty_manager
        .spawn_for_project(
            session_id,
            project,
            move |chunk| {
                let _ = app.emit(&event_name, chunk);
            },
            move || {
                let _ = exit_app.emit(&exit_event_name, ());
            },
        )?;
    Ok(())
}

/// Splits a new pane at `cwd`, with no project/setup-commands attached — a
/// plain shell at the same working directory (components.md, Split Pane Container).
/// Also the IPC behind the frontend's `openPlainTerminal`, which the FR-01
/// launch auto-open uses for the "Home" entry precisely *because* this never
/// runs setup commands (security audit 2026-09-24, L7) — keep it that way.
#[tauri::command]
pub fn split_pane(
    app: AppHandle,
    session_id: String,
    cwd: String,
    state: State<AppState>,
) -> Result<(), AppError> {
    // Not a security gate (ADR-0014, security audit 2026-08-12 L5) —
    // `split_pane` doesn't otherwise touch `state.store`, so this is purely
    // defensive null-safety against being called before `init_store` has
    // run, same as every other command's check. (Originally added, security
    // audit 2026-07-20 M1, as a real lock-state gate — that framing no
    // longer applies now that there's no locked state to gate.)
    state.store.lock().unwrap().as_ref().ok_or_else(AppError::not_ready)?;
    let session_id = parse_uuid(&session_id)?;
    let event_name = output_event_name(session_id);
    let exit_event_name = exit_event_name(session_id);
    let exit_app = app.clone();
    state.pty_manager.spawn(
        session_id,
        std::path::Path::new(&cwd),
        move |chunk| {
            let _ = app.emit(&event_name, chunk);
        },
        move || {
            let _ = exit_app.emit(&exit_event_name, ());
        },
    )?;
    Ok(())
}

/// The pane's output and exit listeners are registered: release the output
/// (and exit notification) `pty_manager` has been holding for this session and
/// stream live from now on (ADR-0007 addendum). Idempotent, and deliberately
/// not an error for a session that doesn't exist *yet* — the frontend fires
/// `open_terminal` and this concurrently, so this can win the race; the
/// request is remembered and applied when the session appears. Takes only a
/// session id and touches no project data, same class as `write_terminal`.
/// `async` on purpose: it may flush held output while holding the session's
/// output-gate lock, and a plain `pub fn` command runs on the main thread —
/// which must never be what an emitting reader thread could be waiting for
/// (see `pty_manager::OutputGate`).
#[tauri::command(async)]
pub fn attach_terminal(session_id: String, state: State<AppState>) -> Result<(), AppError> {
    let session_id = parse_uuid(&session_id)?;
    state.pty_manager.attach(session_id);
    Ok(())
}

#[tauri::command]
pub fn write_terminal(session_id: String, data: String, state: State<AppState>) -> Result<(), AppError> {
    let session_id = parse_uuid(&session_id)?;
    state.pty_manager.write(session_id, &data)?;
    Ok(())
}

#[tauri::command]
pub fn resize_terminal(
    session_id: String,
    rows: u16,
    cols: u16,
    state: State<AppState>,
) -> Result<(), AppError> {
    let session_id = parse_uuid(&session_id)?;
    state.pty_manager.resize(session_id, rows, cols)?;
    Ok(())
}

/// Closes exactly one pane's session — never affects any other pane (ADR-0007).
/// `async` on purpose: ending the shell can wait out a short grace period,
/// which must not happen on the main thread.
#[tauri::command(async)]
pub fn close_terminal(session_id: String, state: State<AppState>) -> Result<(), AppError> {
    let session_id = parse_uuid(&session_id)?;
    state.pty_manager.close(session_id)?;
    Ok(())
}

/// FR-27: names of the programs that closing these terminals would stop.
#[tauri::command(async)]
pub fn running_commands(session_ids: Vec<String>, state: State<AppState>) -> Result<Vec<String>, AppError> {
    let ids = session_ids.iter().map(|id| parse_uuid(id)).collect::<Result<Vec<_>, _>>()?;
    Ok(state.pty_manager.running_commands(Some(&ids)))
}

/// FR-27: called for every attempt to close the window. If programs are
/// running, has the frontend ask and says no for now.
pub fn may_close(app: &AppHandle) -> bool {
    let running = app.state::<AppState>().pty_manager.running_commands(None);
    if app.state::<CloseGuard>().may_close(!running.is_empty(), Instant::now()) {
        return true;
    }
    // If nobody can be asked, closing is what was requested.
    app.emit(BLOCKED_EVENT, running).is_err()
}

/// FR-27: the user's answer to that question.
#[tauri::command]
pub fn answer_close(close: bool, app: AppHandle, window: tauri::WebviewWindow) -> Result<(), AppError> {
    if !close {
        app.state::<CloseGuard>().declined();
        return Ok(());
    }
    // The programs may have changed directory since the question was asked.
    flush_session_on_close(&app.state::<AppState>());
    window.destroy().map_err(|e| AppError { kind: "window", message: e.to_string() })
}

/// Copies the current data file to `destination` (FR-07).
#[tauri::command]
pub fn export_config(destination: String, state: State<AppState>) -> Result<(), AppError> {
    config_sync::export(&state.data_file, &PathBuf::from(destination))?;
    Ok(())
}

/// Checks whether `path` still exists on disk (FR-01 edge case: a project's
/// folder may have moved/been deleted since it was added). Read-only,
/// side-effect-free — deliberately the smallest possible surface for this
/// check rather than exposing broader filesystem access to the frontend.
/// `async` on purpose, like `get_git_branch`: a folder on an unresponsive
/// network mount can stall this check, which must not stall the UI.
#[tauri::command(async)]
pub fn path_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

/// The current git branch (or a detached-HEAD short hash) for `path`, shown
/// after the cwd in a pane's title (FR-17). `None` — not an error — when
/// `path` isn't inside a git repository. Read-only, same minimal-surface
/// shape as `path_exists`. `async` on purpose (security audit 2026-09-24, L8):
/// a plain `pub fn` command runs on the main thread, and this touches the
/// filesystem of directories that may not be trustworthy — it must never be
/// able to stall the UI (the read itself is also type- and size-bounded, see
/// `git_status`).
#[tauri::command(async)]
pub fn get_git_branch(path: String) -> Option<String> {
    crate::git_status::current_branch(std::path::Path::new(&path))
}

/// Whether `path`'s git work tree has uncommitted changes to tracked files:
/// `Some(true)` / `Some(false)`, or `None` ("unknown") when it isn't a
/// repository, git is unavailable, or the probe timed out — never an error.
/// Feeds the sidebar's "Git changes" filter. Unlike `get_git_branch` this has
/// to spawn `git`, so it is `async` (off the main thread) and the spawn is
/// hardened and time-bounded — see `git_status::is_dirty` for the threat model.
#[tauri::command(async)]
pub fn get_git_dirty(path: String) -> Option<bool> {
    crate::git_status::is_dirty(std::path::Path::new(&path))
}

/// The platform home directory, resolved once at startup (`AppState.home_dir`
/// — the same value FR-01's fresh-store seeding uses). Exposed read-only so
/// the frontend can fall back to it for the FR-01 launch auto-open when no
/// "Home" project exists in the sidebar (installs whose data file already
/// existed before that seeding shipped never get one). `None` if it
/// couldn't be resolved, same as the seeding path's own fallback.
#[tauri::command]
pub fn home_dir(state: State<AppState>) -> Option<String> {
    state.home_dir.as_ref().map(|p| p.to_string_lossy().to_string())
}

/// Opens a terminal pane at the platform home directory directly, bypassing
/// the project store entirely — the FR-01 launch-auto-open fallback for when
/// no "Home" project exists to reuse `open_terminal`'s project-lookup path.
/// No setup commands run (there is no `Project` here to have any). Same
/// event-wiring shape as `open_terminal` otherwise.
#[tauri::command]
pub fn open_home_terminal(app: AppHandle, session_id: String, state: State<AppState>) -> Result<(), AppError> {
    let session_id = parse_uuid(&session_id)?;
    let home_dir = state
        .home_dir
        .clone()
        .ok_or_else(|| AppError { kind: "not_found", message: "Home directory not resolved".to_string() })?;

    let event_name = output_event_name(session_id);
    let exit_event_name = exit_event_name(session_id);
    let exit_app = app.clone();
    state.pty_manager.spawn(
        session_id,
        &home_dir,
        move |chunk| {
            let _ = app.emit(&event_name, chunk);
        },
        move || {
            let _ = exit_app.emit(&exit_event_name, ());
        },
    )?;
    Ok(())
}

/// Imports `source`, replacing all local project data (ADR-0008 — replace,
/// not merge). Re-loads from the new file afterward so the in-memory list
/// reflects the import immediately, without requiring an app restart.
#[tauri::command]
pub fn import_config(source: String, state: State<AppState>) -> Result<Vec<SidebarEntryDto>, AppError> {
    config_sync::import(&PathBuf::from(source), &state.data_file)?;
    // An imported file (e.g. exported from a device that predates the
    // Home-seed) may lack the "Home" entry; `load` restores it, same as
    // `init_store` would on the next launch.
    let store = ProjectStore::load(state.data_file.clone(), state.home_dir.clone())?;
    let entries = store.entries().iter().map(SidebarEntryDto::from).collect();
    *state.store.lock().unwrap() = Some(store);
    Ok(entries)
}

/// Resolves each leaf's live cwd through `pty_manager`, keyed by its runtime
/// session id (unparseable ids are simply "unknown").
fn resolve_live_cwds(layout: &mut SessionLayout, state: &AppState) {
    layout.resolve_live_cwds(|sid| {
        let id = Uuid::parse_str(sid).ok()?;
        state.pty_manager.live_cwd(id).map(|p| p.to_string_lossy().into_owned())
    });
}

/// Writes `layout` to `session.json` under the `session_latest` lock, so a
/// debounced frontend save and the window-close flush can never interleave.
fn persist_session(state: &AppState, mut layout: SessionLayout) -> Result<(), AppError> {
    let mut latest = state.session_latest.lock().unwrap();
    resolve_live_cwds(&mut layout, state);
    let result = session_store::save(&state.session_file, &layout);
    // Keep the snapshot *with* its runtime ids so the close hook can resolve
    // live cwds again later — they are stripped only when written.
    *latest = Some(layout);
    result.map_err(|e| AppError { kind: "io", message: e.to_string() })
}

/// Called by the `CloseRequested` hook in `lib.rs` (every close path, not just
/// the title bar's button): re-resolves live cwds against the last snapshot
/// and writes it, before any PTY is torn down. A no-op if the frontend never
/// sent a snapshot this run — so a launch that never got that far cannot
/// overwrite a good saved layout with nothing. Best-effort: closing must
/// never fail or hang on this.
pub fn flush_session_on_close(state: &AppState) {
    let latest = state.session_latest.lock().unwrap().clone();
    if let Some(layout) = latest {
        if let Err(e) = persist_session(state, layout) {
            eprintln!("warning: failed to save the session layout on close: {}", e.message);
        }
    }
}

/// FR-19: the previous session's layout, validated for restore (ADR-0015), or
/// `None` if there is nothing usable — never an error for a missing/corrupt
/// file. Missing directories fall back to the home directory; projects that
/// no longer exist are nulled out. Does not check the `restore_session`
/// preference — the frontend owns that decision (it already holds settings).
/// `async` on purpose: checking every saved directory can stall on an
/// unresponsive network mount, which must block neither the main thread nor
/// (hence the lock being taken per lookup) the project store.
#[tauri::command(async)]
pub fn get_session(state: State<AppState>) -> Result<Option<SessionLayout>, AppError> {
    state.store.lock().unwrap().as_ref().ok_or_else(AppError::not_ready)?;
    let project_exists = |id: &str| {
        let Ok(id) = Uuid::parse_str(id) else { return false };
        state.store.lock().unwrap().as_ref().is_some_and(|store| store.find_project(id).is_some())
    };
    let home = state
        .home_dir
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "/".to_string());
    Ok(session_store::load(
        &state.session_file,
        |p| std::path::Path::new(p).is_dir(),
        project_exists,
        &home,
    ))
}

/// FR-19: records the workspace layout. The frontend debounces and sends a
/// snapshot after every layout change (plus a slow refresh, since a `cd`
/// raises no layout event); the live cwd of each pane is resolved here, at
/// save time. No store-readiness check: it touches no project data.
#[tauri::command]
pub fn save_session(layout: SessionLayout, state: State<AppState>) -> Result<(), AppError> {
    persist_session(&state, layout)
}

/// Reads current settings (FR-13). Deliberately does **not** check
/// `state.store` — settings must be readable before `init_store` is ever
/// called, unlike every project-data command above.
#[tauri::command]
pub fn get_settings(state: State<AppState>) -> Result<SettingsDto, AppError> {
    let settings = settings_store::load(&state.settings_file)?;
    Ok(settings.into())
}

/// Saves settings wholesale (FR-13) — same whole-object style as
/// `update_project`, not per-field patches. Validates keybinding conflicts
/// (settings_store::save) before writing. No store-readiness check, same
/// reasoning as `get_settings`.
#[tauri::command]
pub fn save_settings(settings: SettingsDto, state: State<AppState>) -> Result<SettingsDto, AppError> {
    let mut settings: Settings = settings.into();
    // FR-18: clamp before saving *and* before returning, so the frontend's
    // in-memory width always matches what actually landed on disk (settings_store::save
    // clamps defensively on its own as well).
    settings.sidebar_width = settings_store::clamp_sidebar_width(settings.sidebar_width);
    settings_store::save(&state.settings_file, &settings)?;
    Ok(settings.into())
}

/// FR-22 — a foreground command finished in the pane `session_id`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommandFinished {
    session_id: String,
    command: String,
    seconds: u64,
}

const COMMAND_POLL_INTERVAL: Duration = Duration::from_secs(1);
/// Shorter commands are never reported.
const COMMAND_MIN_DURATION: Duration = Duration::from_secs(10);

/// FR-22 — reports finished commands to the frontend, which knows whether the
/// user can see the pane and decides about notifying.
pub fn watch_commands(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(COMMAND_POLL_INTERVAL);
        let finished =
            app.state::<AppState>().pty_manager.finished_commands(Instant::now(), COMMAND_MIN_DURATION);
        for (session_id, finished) in finished {
            let _ = app.emit(
                "command-finished",
                CommandFinished {
                    session_id: session_id.to_string(),
                    command: finished.command,
                    seconds: finished.duration.as_secs(),
                },
            );
        }
    });
}

/// FR-22 — shows a desktop notification about one pane. `async`: it waits for
/// the notification service, which must not happen on the main thread.
#[tauri::command(async)]
pub fn show_notification(
    app: AppHandle,
    session_id: String,
    title: String,
    body: String,
    notifier: State<Notifier>,
) -> Result<(), AppError> {
    let session_id = parse_uuid(&session_id)?;
    notifier
        .show(&app, session_id, &title, &body)
        .map_err(|e| AppError { kind: "io", message: format!("Could not show a notification: {e}") })
}

/// FR-28: replaces what is known about the programs' states. Not `async`, so
/// that two calls cannot overtake each other.
#[tauri::command]
pub fn set_program_states(states: HashMap<String, String>, state: State<AppState>) {
    *state.program_states.lock().unwrap() = states;
}

/// FR-24: the tabs the phone sees, taken from the layout the frontend last sent.
fn remote_tabs(layout: &SessionLayout, states: &HashMap<String, String>) -> Vec<RemoteTab> {
    /// `None` for a pane without a terminal, and for a split of only those.
    fn arranged(node: &PaneLayout, states: &HashMap<String, String>) -> Option<RemoteLayout> {
        match node {
            PaneLayout::Leaf { cwd, session_id } => session_id.as_ref().map(|session| {
                let folder = std::path::Path::new(cwd).file_name().map_or(cwd.into(), |n| n.to_string_lossy().into_owned());
                RemoteLayout::Pane(RemotePane { session: session.clone(), folder, status: states.get(session).cloned() })
            }),
            PaneLayout::Split { direction, sizes, children } => {
                let shown = children.iter().zip(sizes).filter_map(|(child, size)| Some((*size, arranged(child, states)?)));
                let (sizes, mut children): (Vec<f64>, Vec<_>) = shown.unzip();
                match children.len() {
                    0 | 1 => children.pop(),
                    _ => Some(RemoteLayout::Split { direction: *direction, sizes, children }),
                }
            }
        }
    }
    let tab = |tab: &TabLayout| {
        let root = arranged(&tab.root, states)?;
        Some(RemoteTab { id: tab.id.clone(), name: tab.project_name.clone(), project: tab.project_id.clone(), root })
    };
    layout.tabs.iter().filter_map(tab).collect()
}

/// FR-29: every project of the sidebar, in its order.
fn remote_projects(entries: &[SidebarEntry]) -> Vec<RemoteProject> {
    let project = |p: &Project, folder: Option<&str>| RemoteProject {
        id: p.id.to_string(),
        name: p.name.clone(),
        folder: folder.map(str::to_string),
    };
    entries
        .iter()
        .flat_map(|entry| match entry {
            SidebarEntry::Project(p) => vec![project(p, None)],
            SidebarEntry::Folder(f) => f.members.iter().map(|p| project(p, Some(&f.name))).collect(),
        })
        .collect()
}

/// Connects `remote_access` to the rest of the app (ADR-0019).
pub struct AppRemoteHost(pub AppHandle);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotRequest {
    request_id: String,
    session_id: String,
}

/// Rows and columns.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PhoneSize {
    session_id: String,
    size: Option<(u16, u16)>,
}

impl RemoteHost for AppRemoteHost {
    fn workspace(&self) -> RemoteWorkspace {
        let state = self.0.state::<AppState>();
        let projects = state.store.lock().unwrap().as_ref().map(|s| remote_projects(s.entries())).unwrap_or_default();
        let latest = state.session_latest.lock().unwrap();
        let states = state.program_states.lock().unwrap();
        let tabs = latest.as_ref().map(|layout| remote_tabs(layout, &states)).unwrap_or_default();
        RemoteWorkspace { tabs, projects }
    }

    fn watch(&self, session: Uuid, viewer: Viewer) -> bool {
        self.0.state::<AppState>().pty_manager.watch(session, viewer)
    }

    fn request_snapshot(&self, request: Uuid, session: Uuid) {
        let payload = SnapshotRequest { request_id: request.to_string(), session_id: session.to_string() };
        let _ = self.0.emit("remote-snapshot", payload);
    }

    fn type_into(&self, session: Uuid, data: &str) {
        // The terminal may just have ended; the phone hears about that anyway.
        let _ = self.0.state::<AppState>().pty_manager.write(session, data);
    }

    fn open_project(&self, project: Uuid) {
        // Opening a project is the frontend's; it also ignores unknown ones.
        let _ = self.0.emit("remote-open-project", project.to_string());
    }

    // The arrangement of the panes is the frontend's too.
    fn split_pane(&self, session: Uuid) {
        let _ = self.0.emit("remote-split-pane", session.to_string());
    }

    fn close_pane(&self, session: Uuid) {
        let _ = self.0.emit("remote-close-pane", session.to_string());
    }

    fn close_tab(&self, tab: &str) {
        let _ = self.0.emit("remote-close-tab", tab);
    }

    fn fit(&self, session: Uuid, size: Option<(u16, u16)>) {
        // The pane decides its terminal's size, so it has to know.
        let _ = self.0.emit("remote-fit", PhoneSize { session_id: session.to_string(), size });
    }

    fn folder(&self, place: &Place) -> Option<PathBuf> {
        match place {
            Place::Home => self.0.path().home_dir().ok(),
            Place::Pane(session) => self.0.state::<AppState>().pty_manager.live_cwd(*session),
            Place::Folder(path) => Some(path.clone()),
        }
    }

    fn changed(&self) {
        let _ = self.0.emit("remote-changed", ());
    }

    fn asset(&self, path: &str) -> Option<Asset> {
        self.0.asset_resolver().get(path.to_string()).map(|a| Asset { bytes: a.bytes, mime: a.mime_type })
    }
}

fn remote_error(message: String) -> AppError {
    AppError { kind: "remote", message }
}

// FR-24. All `async`: they wait for Tailscale, the disk or a lock that a
// starting server holds, none of which may happen on the main thread.

#[tauri::command(async)]
pub fn remote_status(remote: State<RemoteAccess>) -> Status {
    remote.status()
}

#[tauri::command(async)]
pub fn remote_start(remote: State<RemoteAccess>) -> Result<(), AppError> {
    remote.start().map_err(remote_error)
}

#[tauri::command(async)]
pub fn remote_stop(remote: State<RemoteAccess>) {
    remote.stop();
}

#[tauri::command(async)]
pub fn remote_offer_pairing(remote: State<RemoteAccess>) -> Result<PairingOffer, AppError> {
    remote.offer_pairing().map_err(remote_error)
}

#[tauri::command(async)]
pub fn remote_cancel_pairing(remote: State<RemoteAccess>) {
    remote.cancel_pairing();
}

#[tauri::command(async)]
pub fn remote_answer_pairing(id: String, accept: bool, remote: State<RemoteAccess>) -> Result<(), AppError> {
    if remote.answer_pairing(parse_uuid(&id)?, accept) || !accept {
        return Ok(());
    }
    Err(remote_error("The phone is no longer waiting. Show a new QR code and try again.".to_string()))
}

#[tauri::command(async)]
pub fn remote_remove_device(id: String, remote: State<RemoteAccess>) -> Result<(), AppError> {
    remote.remove_device(parse_uuid(&id)?).map_err(|e| {
        remote_error(format!("Disconnected, but the change could not be saved, so the device returns after a restart: {e}"))
    })
}

/// The desktop's answer to a "remote-snapshot" event.
#[tauri::command(async)]
pub fn remote_deliver_snapshot(
    request_id: String,
    data: String,
    rows: u16,
    cols: u16,
    seq: u64,
    remote: State<RemoteAccess>,
) -> Result<(), AppError> {
    remote.deliver_snapshot(parse_uuid(&request_id)?, Snapshot { data, rows, cols, seq });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    /// ADR-0019, rule 8: names and folder names only.
    #[test]
    fn the_phone_gets_names_and_the_arrangement_and_nothing_else() {
        let layout: SessionLayout = serde_json::from_value(serde_json::json!({
            "version": 1, "activeTabId": null,
            "tabs": [{ "id": "t", "projectId": "p", "projectName": "Shop", "focusedLeaf": 0, "root": {
                "type": "split", "direction": "row", "sizes": [0.25, 0.5, 0.25], "children": [
                    { "type": "leaf", "cwd": "/home/me/shop", "sessionId": "one" },
                    { "type": "leaf", "cwd": "/", "sessionId": "two" },
                    { "type": "leaf", "cwd": "/no/session/id" },
                ]}}]
        }))
        .unwrap();
        let states = HashMap::from([("two".to_string(), "blocked".to_string()), ("gone".to_string(), "done".to_string())]);
        assert_eq!(
            serde_json::to_value(remote_tabs(&layout, &states)).unwrap(),
            serde_json::json!([{ "id": "t", "name": "Shop", "project": "p", "root": {
                "direction": "row", "sizes": [0.25, 0.5], "children": [
                    { "session": "one", "folder": "shop" }, { "session": "two", "folder": "/", "status": "blocked" }] }}])
        );

        let store_dir = tempdir().unwrap();
        let mut store = ProjectStore::load(store_dir.path().join("p"), None).unwrap();
        let api = store
            .add(ProjectInput { name: "API".into(), path: store_dir.path().into(), setup_commands: vec!["export KEY=1".into()], notes: "note".into() })
            .unwrap();
        assert_eq!(
            serde_json::to_value(remote_projects(store.entries())).unwrap(),
            serde_json::json!([{ "id": api.id.to_string(), "name": "API" }])
        );
    }

    #[test]
    fn path_exists_true_for_a_real_directory() {
        let dir = tempdir().unwrap();
        assert!(path_exists(dir.path().to_string_lossy().to_string()));
    }

    #[test]
    fn path_exists_false_for_a_missing_path() {
        assert!(!path_exists("/definitely/does/not/exist/xyz".to_string()));
    }

    /// Regression (FR-11, 2026-07-23): every drop of a project into a folder
    /// failed with "missing field `folder_id`". `#[serde(rename_all)]` on an
    /// enum renames *variants* only, never a struct variant's fields, and
    /// Tauri camel→snake-cases top-level command arguments only — never
    /// anything nested inside a payload. So the frontend's `folderId`
    /// (`src/lib/api/index.ts`, `MoveDestinationDto`) never matched.
    ///
    /// These two tests deserialize the exact JSON the frontend emits, which
    /// is the layer the defect actually lived at — a frontend test asserting
    /// against the frontend's own shape provably cannot catch this, and the
    /// existing `src/lib/api/index.test.ts:124` is exactly that test.
    #[test]
    fn move_destination_deserializes_the_frontend_folder_payload() {
        let json = r#"{"type":"folder","folderId":"3f2504e0-4f89-11d3-9a0c-0305e82c3301"}"#;
        let parsed: MoveDestinationDto = serde_json::from_str(json).expect("frontend folder payload must deserialize");
        match parsed {
            MoveDestinationDto::Folder { folder_id } => {
                assert_eq!(folder_id, "3f2504e0-4f89-11d3-9a0c-0305e82c3301");
            }
            other => panic!("expected Folder, got {other:?}"),
        }
    }

    #[test]
    fn move_destination_deserializes_the_frontend_top_level_payload() {
        let parsed: MoveDestinationDto =
            serde_json::from_str(r#"{"type":"topLevel"}"#).expect("frontend topLevel payload must deserialize");
        assert!(matches!(parsed, MoveDestinationDto::TopLevel));
    }

    /// FR-11 "Add project here" (design v3.7): `add_project` takes its
    /// destination as `Option<MoveDestinationDto>` — the plain Add Project
    /// form sends JSON `null` explicitly, so that shape must deserialize to
    /// `None` rather than erroring. Deserializing the *whole argument object*
    /// (not a bare `"null"`, which would be a tautology about `Option`) is the
    /// layer that actually matters: it is the shape Tauri hands the command.
    #[test]
    fn add_project_deserializes_the_frontend_argument_object() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct AddProjectArgs {
            input: ProjectInputDto,
            destination: Option<MoveDestinationDto>,
        }

        let plain = r#"{"input":{"name":"demo","path":"/tmp/demo","setupCommands":["nvm use"],"notes":""},"destination":null}"#;
        let parsed: AddProjectArgs =
            serde_json::from_str(plain).expect("a plain add sends destination: null");
        assert!(parsed.destination.is_none());
        assert_eq!(parsed.input.name, "demo");
        assert_eq!(parsed.input.setup_commands, vec!["nvm use".to_string()]);

        let into_folder = r#"{"input":{"name":"demo","path":"/tmp/demo","setupCommands":[],"notes":""},"destination":{"type":"folder","folderId":"3f2504e0-4f89-11d3-9a0c-0305e82c3301"}}"#;
        let parsed: AddProjectArgs = serde_json::from_str(into_folder)
            .expect("an 'Add project here' sends the folder destination");
        match parsed.destination {
            Some(MoveDestinationDto::Folder { folder_id }) => {
                assert_eq!(folder_id, "3f2504e0-4f89-11d3-9a0c-0305e82c3301");
            }
            other => panic!("expected Folder, got {other:?}"),
        }
    }
}
