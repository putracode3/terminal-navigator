//! One running copy of the app, and bringing its window to the front from
//! outside (FR-26, ADR-0020).
//!
//! A second start does not open a second window: it asks the running copy,
//! over the session bus, to show its own. That is also what makes a global
//! shortcut possible under Wayland, where only the desktop can own one: it
//! runs `terminal-navigator --toggle`.

use std::sync::mpsc::{Receiver, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use tauri::WebviewWindow;
use zbus::blocking::{connection::Builder, Connection, Proxy};
use zbus::fdo::RequestNameFlags;

const NAME: &str = "com.dennysetiawisnugraha.TerminalNavigator";
const PATH: &str = "/com/dennysetiawisnugraha/TerminalNavigator";
const TOGGLE_ARG: &str = "--toggle";
/// A running copy only has to note the request, so this is generous.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(3);
/// How long the desktop gets to focus the window when asked nicely.
const FOCUS_WAIT: Duration = Duration::from_millis(120);

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Request {
    Show,
    /// Show, or minimize if the window already has the focus.
    Toggle,
}

impl Request {
    pub fn from_args(mut args: impl Iterator<Item = String>) -> Self {
        if args.any(|arg| arg == TOGGLE_ARG) { Self::Toggle } else { Self::Show }
    }
}

struct Instance(Mutex<Sender<Request>>);

#[zbus::interface(name = "com.dennysetiawisnugraha.TerminalNavigator")]
impl Instance {
    fn activate(&self, toggle: bool) {
        let request = if toggle { Request::Toggle } else { Request::Show };
        // Fails only while the app is closing.
        let _ = self.0.lock().unwrap().send(request);
    }
}

pub enum Start {
    /// This is the only copy. It stays so while the connection is kept.
    First(Connection),
    /// Another copy is running and has been told.
    HandedOver,
}

/// Fails when there is no session bus or the running copy does not answer.
pub fn start(bus: Builder<'_>, request: Request, requests: Sender<Request>) -> zbus::Result<Start> {
    // The object is there before the name is, so a caller can't miss it.
    let connection = bus
        .method_timeout(ANSWER_TIMEOUT)
        .serve_at(PATH, Instance(Mutex::new(requests)))?
        .build()?;
    match connection.request_name_with_flags(NAME, RequestNameFlags::DoNotQueue.into()) {
        Ok(_) => Ok(Start::First(connection)),
        Err(zbus::Error::NameTaken) => {
            Proxy::new(&connection, NAME, PATH, NAME)?
                .call_method("Activate", &(request == Request::Toggle))?;
            Ok(Start::HandedOver)
        }
        Err(e) => Err(e),
    }
}

/// Handles requests from later starts for as long as the app runs.
pub fn serve(window: WebviewWindow, connection: Connection, requests: Receiver<Request>) {
    thread::spawn(move || {
        let _keeps_the_name = connection;
        for request in requests {
            let result = if request == Request::Toggle && window.is_focused().unwrap_or(false) {
                window.minimize()
            } else {
                bring_to_front(&window)
            };
            if let Err(e) = result {
                eprintln!("warning: could not show or hide the window: {e}");
            }
        }
    });
}

/// GNOME on Wayland does not let an application raise its own window unless
/// the start that asked for it carried a token, and GNOME's custom shortcuts
/// carry none. A window that newly appears does get the focus, so where asking
/// fails the window is taken away and put back. It keeps its size and state.
fn bring_to_front(window: &WebviewWindow) -> tauri::Result<()> {
    window.unminimize()?;
    window.set_focus()?;
    thread::sleep(FOCUS_WAIT);
    if !window.is_focused()? {
        window.hide()?;
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Child, Command, Stdio};
    use std::sync::mpsc::channel;

    /// A session bus of its own, so the test never meets a running copy.
    struct Bus(Child, String);

    impl Bus {
        fn new() -> Self {
            let mut daemon = Command::new("dbus-daemon")
                .args(["--session", "--nofork", "--print-address"])
                .stdout(Stdio::piped())
                .spawn()
                .expect("dbus-daemon is needed for this test");
            let mut address = String::new();
            BufReader::new(daemon.stdout.take().unwrap()).read_line(&mut address).unwrap();
            Self(daemon, address.trim().to_string())
        }

        fn connect(&self) -> Builder<'_> {
            Builder::address(self.1.as_str()).unwrap()
        }
    }

    impl Drop for Bus {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn only_the_toggle_argument_asks_for_toggling() {
        let request = |args: &[&str]| Request::from_args(args.iter().map(|a| a.to_string()));
        assert_eq!(request(&["terminal-navigator"]), Request::Show);
        assert_eq!(request(&["terminal-navigator", "--toggle"]), Request::Toggle);
    }

    #[test]
    fn a_second_start_hands_its_request_to_the_first() {
        let bus = Bus::new();
        let (sender, requests) = channel();
        let first = start(bus.connect(), Request::Show, sender).unwrap();
        assert!(matches!(first, Start::First(_)));
        assert!(requests.try_recv().is_err(), "the first start asks nobody");

        for request in [Request::Toggle, Request::Show] {
            let second = start(bus.connect(), request, channel().0).unwrap();
            assert!(matches!(second, Start::HandedOver));
            assert_eq!(requests.recv_timeout(ANSWER_TIMEOUT), Ok(request));
        }
    }

    #[test]
    fn the_name_is_free_again_once_the_first_is_gone() {
        let bus = Bus::new();
        let first = start(bus.connect(), Request::Show, channel().0).unwrap();
        drop(first);
        // The bus notices the closed connection on its own time.
        for _ in 0..50 {
            if let Ok(Start::First(_)) = start(bus.connect(), Request::Show, channel().0) {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("the name was never released");
    }
}
