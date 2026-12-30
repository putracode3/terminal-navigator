mod close_guard;
mod command_runner;
mod commands;
mod config_sync;
mod crypto;
mod error;
mod git_status;
mod notifier;
mod project_store;
mod pty_manager;
mod remote_access;
mod session_store;
mod settings_store;
mod single_instance;
mod webkit_env;

use std::sync::Mutex;

use tauri::Manager;

use commands::AppState;
use notifier::Notifier;
use pty_manager::PtyManager;
use remote_access::RemoteAccess;
use single_instance::{Request, Start};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before anything starts a thread or WebKit initializes — see the module.
    webkit_env::apply();

    // Development builds may run next to the installed app.
    let (sender, requests) = std::sync::mpsc::channel();
    let mut instance = None;
    if !cfg!(debug_assertions) {
        let request = Request::from_args(std::env::args());
        match zbus::blocking::connection::Builder::session().and_then(|bus| single_instance::start(bus, request, sender)) {
            Ok(Start::First(connection)) => instance = Some((connection, requests)),
            Ok(Start::HandedOver) => return,
            // Without a bus the app still works, just without this feature.
            Err(e) => eprintln!("warning: could not look for a running copy: {e}"),
        }
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(move |app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve app data directory");
            std::fs::create_dir_all(&data_dir).expect("failed to create app data directory");
            // Security audit 2026-07-20, M3: restrict the directory holding
            // the project data to owner-only. Without this, the directory
            // (and the data file inside it) end up with whatever
            // permissions the OS default/umask gives — this app shouldn't
            // rely on an ancestor directory happening to be locked down.
            // Since ADR-0014 removed encryption, this is the data's only
            // protection, not a defense-in-depth layer.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Err(e) = std::fs::set_permissions(&data_dir, std::fs::Permissions::from_mode(0o700)) {
                    eprintln!("warning: failed to restrict app data directory permissions: {e}");
                }
            }

            // Seeds a fresh (first-run) store with a "Home" project
            // (project_store::load) so the sidebar is never totally empty
            // on first launch. Not fatal if this can't be resolved — the
            // fresh store then just starts empty, same as before this
            // existed.
            let home_dir = app.path().home_dir().ok();
            if home_dir.is_none() {
                eprintln!("warning: failed to resolve home directory — the sidebar will start empty on first launch");
            }

            app.manage(AppState {
                store: Mutex::new(None),
                data_file: data_dir.join("projects.enc"),
                settings_file: data_dir.join("settings.json"),
                home_dir,
                pty_manager: PtyManager::new(),
                session_file: data_dir.join("session.json"),
                session_latest: Mutex::new(None),
                program_states: Mutex::default(),
            });
            app.manage(Notifier::default());
            app.manage(close_guard::CloseGuard::default());
            app.manage(RemoteAccess::new(
                Box::new(commands::AppRemoteHost(app.handle().clone())),
                data_dir.join("remote.json"),
                tauri::async_runtime::handle().inner().clone(),
            ));
            commands::watch_commands(app.handle().clone());

            // tauri.conf.json's `"maximized": true` alone is unreliable on Linux:
            // the window manager can ignore a maximize request made before the
            // window is actually mapped. Maximizing explicitly here (after the
            // window exists, before it's shown — see `"visible": false` in
            // tauri.conf.json) avoids both the ignored-request race and any
            // visible flash of the small pre-maximize size.
            let window = app
                .get_webview_window("main")
                .expect("no window with label \"main\" — check tauri.conf.json's window label");

            // Maximize is a cosmetic nicety: if the window manager rejects or
            // doesn't support it, fall back to the normal windowed size rather
            // than take the whole app down over it.
            if let Err(e) = window.maximize() {
                eprintln!("warning: failed to maximize the main window on startup: {e}");
            }

            // Becoming visible at all is not optional — tauri.conf.json starts
            // the window hidden, so if this fails the app would otherwise hang
            // with no window and no explanation. Fail loudly instead.
            window.show().expect("failed to show the main window");

            if let Some((connection, requests)) = instance.take() {
                single_instance::serve(window, connection, requests);
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // FR-19 (ADR-0015): flush the layout on *any* close path, while
            // the PTYs still exist to be asked for their live cwd.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                commands::flush_session_on_close(&window.state::<AppState>());
                if !commands::may_close(window.app_handle()) {
                    api.prevent_close();
                }
            }
            if let tauri::WindowEvent::Focused(true) = event {
                window.state::<Notifier>().window_gained_focus();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::init_store,
            commands::migrate_and_load,
            commands::list_sidebar_entries,
            commands::add_project,
            commands::update_project,
            commands::delete_project,
            commands::merge_projects,
            commands::move_project,
            commands::reorder_folder,
            commands::rename_folder,
            commands::open_terminal,
            commands::home_dir,
            commands::open_home_terminal,
            commands::split_pane,
            commands::attach_terminal,
            commands::write_terminal,
            commands::resize_terminal,
            commands::close_terminal,
            commands::running_commands,
            commands::answer_close,
            commands::set_program_states,
            commands::export_config,
            commands::import_config,
            commands::path_exists,
            commands::get_git_branch,
            commands::get_git_dirty,
            commands::get_settings,
            commands::save_settings,
            commands::get_session,
            commands::save_session,
            commands::show_notification,
            commands::remote_status,
            commands::remote_start,
            commands::remote_stop,
            commands::remote_offer_pairing,
            commands::remote_cancel_pairing,
            commands::remote_answer_pairing,
            commands::remote_remove_device,
            commands::remote_deliver_snapshot,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                remote_access::remove_unfinished();
            }
        });
}
