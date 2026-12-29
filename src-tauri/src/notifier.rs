//! Desktop notifications over D-Bus (FR-22, ADR-0018).
//!
//! What a click does depends on whether the window has focus, because of how
//! GNOME works. A notification that declares a click action only reports the
//! click, and on Wayland this app may not raise its own window in response.
//! One without an action makes GNOME raise the window itself, but is reported
//! as merely "dismissed". So:
//! - window focused (the pane is in another tab): declare the action;
//! - window not focused: don't, and read "dismissed, and the window gained
//!   focus at the same moment" as a click.

use std::collections::HashMap;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;
use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::Value;

const SERVICE: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
/// The installed `.desktop` file's name, which is how the desktop finds the
/// app's icon, its notification settings and the window to raise.
const DESKTOP_ENTRY: &str = "Terminal Navigator";
const CLOSED_BY_USER: u32 = 2;
const MAX_TEXT_CHARS: usize = 200;
/// How far apart "dismissed" and "window gained focus" may be for one click.
const CLICK_WINDOW: Duration = Duration::from_secs(1);

/// Emitted with the pane's session id when its notification is clicked.
pub const ACTIVATED_EVENT: &str = "notification-activated";

struct Open {
    session: Uuid,
    has_action: bool,
}

/// Notifications on screen or in the list, by the server's id. The server
/// broadcasts signals about every application's, so unknown ids are normal.
#[derive(Default)]
struct OpenNotifications(HashMap<u32, Open>);

impl OpenNotifications {
    fn shown(&mut self, id: u32, session: Uuid, has_action: bool) {
        self.0.insert(id, Open { session, has_action });
    }

    fn clicked(&mut self, id: u32) -> Option<Uuid> {
        self.0.remove(&id).map(|open| open.session)
    }

    /// The pane to go to if this closing turns out to have been a click.
    fn closed(&mut self, id: u32, reason: u32) -> Option<Uuid> {
        let open = self.0.remove(&id)?;
        (reason == CLOSED_BY_USER && !open.has_action).then_some(open.session)
    }

    /// Raising the window makes GNOME dismiss all of the app's notifications,
    /// newest first; only the first of them may decide where to go.
    fn forget_all(&mut self) {
        self.0.clear();
    }
}

#[derive(Default)]
pub struct Notifier {
    connection: Mutex<Option<Connection>>,
    open: Mutex<OpenNotifications>,
    focus_gained: Mutex<Option<Instant>>,
}

impl Notifier {
    pub fn window_gained_focus(&self) {
        *self.focus_gained.lock().unwrap() = Some(Instant::now());
    }

    /// The session bus connection, made on first use together with the thread
    /// that listens for clicks. Kept open: GNOME removes an application's
    /// notifications when its connection goes away.
    fn connection(&self, app: &AppHandle) -> zbus::Result<Connection> {
        let mut slot = self.connection.lock().unwrap();
        if let Some(connection) = slot.as_ref() {
            return Ok(connection.clone());
        }
        let connection = Connection::session()?;
        let signals = Proxy::new(&connection, SERVICE, PATH, SERVICE)?.receive_all_signals()?;
        let app = app.clone();
        thread::spawn(move || {
            for signal in signals {
                handle_signal(&app, &signal);
            }
            // The bus went away; connect again for the next notification.
            app.state::<Notifier>().connection.lock().unwrap().take();
        });
        *slot = Some(connection.clone());
        Ok(connection)
    }

    /// Shows a notification about one pane. Blocks on D-Bus: never call it on
    /// the main thread.
    pub fn show(&self, app: &AppHandle, session: Uuid, title: &str, body: &str) -> zbus::Result<()> {
        let focused = is_focused(app);
        let actions: &[&str] = if focused { &["default", "Show"] } else { &[] };
        let hints = HashMap::from([("desktop-entry", Value::from(DESKTOP_ENTRY))]);
        let connection = self.connection(app)?;
        // Held across the call, so that a click can't be handled before the
        // notification is known.
        let mut open = self.open.lock().unwrap();
        let id: u32 = connection
            .call_method(
                Some(SERVICE),
                PATH,
                Some(SERVICE),
                "Notify",
                &(
                    "Terminal Navigator",
                    0u32,
                    "terminal-navigator",
                    clean(title),
                    escape_markup(&clean(body)),
                    actions,
                    hints,
                    -1i32,
                ),
            )?
            .body()
            .deserialize()?;
        open.shown(id, session, focused);
        Ok(())
    }
}

fn is_focused(app: &AppHandle) -> bool {
    app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false))
}

fn handle_signal(app: &AppHandle, signal: &zbus::Message) {
    let notifier = app.state::<Notifier>();
    let header = signal.header();
    let session = match header.member().map(|m| m.as_str()) {
        Some("ActionInvoked") => {
            let Ok((id, _action)) = signal.body().deserialize::<(u32, String)>() else { return };
            let session = notifier.open.lock().unwrap().clicked(id);
            // Normally focused already. If not, this is best effort: Wayland
            // may answer with "window is ready" instead of raising it.
            if session.is_some() && !is_focused(app) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_focus();
                }
            }
            session
        }
        Some("NotificationClosed") => {
            let Ok((id, reason)) = signal.body().deserialize::<(u32, u32)>() else { return };
            let session = notifier.open.lock().unwrap().closed(id, reason);
            session.filter(|_| {
                let raised = window_raised_around(&notifier, Instant::now());
                if raised {
                    notifier.open.lock().unwrap().forget_all();
                }
                raised
            })
        }
        _ => None,
    };
    if let Some(session) = session {
        let _ = app.emit(ACTIVATED_EVENT, session.to_string());
    }
}

/// Whether the window gained focus within `CLICK_WINDOW` of `closed`, waiting
/// for it if it hasn't yet: the two reports arrive in either order.
fn window_raised_around(notifier: &Notifier, closed: Instant) -> bool {
    loop {
        let gained = *notifier.focus_gained.lock().unwrap();
        if gained.is_some_and(|at| at + CLICK_WINDOW >= closed) {
            return true;
        }
        if closed.elapsed() >= CLICK_WINDOW {
            return false;
        }
        thread::sleep(Duration::from_millis(30));
    }
}

/// A process chooses its own name, so it may hold anything.
fn clean(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(MAX_TEXT_CHARS).collect()
}

/// The body is interpreted as markup by most notification servers.
fn escape_markup(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_markup_and_control_characters_are_neutralised_and_length_is_bounded() {
        assert_eq!(escape_markup("a <b>&</b>"), "a &lt;b&gt;&amp;&lt;/b&gt;");
        assert_eq!(clean("car\u{1b}[31mgo\n"), "car[31mgo");
        assert_eq!(clean(&"é".repeat(500)).chars().count(), MAX_TEXT_CHARS);
    }

    #[test]
    fn a_click_reports_its_pane_once() {
        let mut open = OpenNotifications::default();
        let pane = Uuid::new_v4();
        open.shown(1, pane, true);

        assert_eq!(open.clicked(99), None, "another application's");
        assert_eq!(open.clicked(1), Some(pane));
        assert_eq!(open.closed(1, CLOSED_BY_USER), None, "already handled");
    }

    #[test]
    fn only_a_user_dismissal_without_an_action_can_be_a_click() {
        let mut open = OpenNotifications::default();
        let pane = Uuid::new_v4();
        open.shown(1, pane, false);
        open.shown(2, pane, false);
        open.shown(3, pane, true);

        assert_eq!(open.closed(1, CLOSED_BY_USER), Some(pane));
        assert_eq!(open.closed(2, 1), None, "expired");
        assert_eq!(open.closed(3, CLOSED_BY_USER), None, "clicks on this one are reported as such");
    }

    #[test]
    fn a_dismissal_is_a_click_only_if_the_window_gained_focus_with_it() {
        let notifier = Notifier::default();
        let long_ago = Instant::now() - CLICK_WINDOW;
        assert!(!window_raised_around(&notifier, long_ago), "never focused");

        notifier.window_gained_focus();
        assert!(window_raised_around(&notifier, Instant::now()), "focus reported first");
        assert!(!window_raised_around(&notifier, Instant::now() + CLICK_WINDOW * 3), "focused long before");
    }
}
