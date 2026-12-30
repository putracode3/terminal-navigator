//! FR-24: the app's terminals on a phone (ADR-0019). Off until the user
//! switches it on, and off again at every launch.
//!
//! What it needs from the rest of the app comes in through `RemoteHost`, so
//! the module can be tested against a real server without a Tauri window.

mod devices;
mod files;
mod pairing;
mod secret;
mod server;
mod tailscale;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::{broadcast, oneshot, watch};
use uuid::Uuid;

use crate::pty_manager::Viewer;
use crate::session_store::SplitDirection;
use devices::Devices;
pub use files::{remove_unfinished, Place};
use pairing::Pairing;
use tailscale::Published;

/// A terminal as listed on the phone. Setup commands and notes must never be
/// added here (ADR-0019, rule 8).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RemotePane {
    pub session: String,
    pub folder: String,
    /// What its program says it is doing (FR-28). Never the program's message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

/// A tab's panes, arranged as on the desktop.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum RemoteLayout {
    Pane(RemotePane),
    Split { direction: SplitDirection, sizes: Vec<f64>, children: Vec<RemoteLayout> },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RemoteTab {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    pub root: RemoteLayout,
}

/// A project of the sidebar, open or not. Its path, setup commands and notes
/// must never be added here (ADR-0019, rule 8).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RemoteProject {
    pub id: String,
    pub name: String,
    /// The sidebar folder it is in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct RemoteWorkspace {
    pub tabs: Vec<RemoteTab>,
    pub projects: Vec<RemoteProject>,
}

/// A pane's screen and recent output, as the desktop's xterm.js has it.
pub struct Snapshot {
    pub data: String,
    pub rows: u16,
    pub cols: u16,
    /// Output batches it contains (see `ViewerEvent::Output`).
    pub seq: u64,
}

pub struct Asset {
    pub bytes: Vec<u8>,
    pub mime: String,
}

pub trait RemoteHost: Send + Sync + 'static {
    fn workspace(&self) -> RemoteWorkspace;
    /// `false` if the terminal does not exist (any more).
    fn watch(&self, session: Uuid, viewer: Viewer) -> bool;
    /// Asks the desktop for a snapshot; it arrives through `deliver_snapshot`.
    fn request_snapshot(&self, request: Uuid, session: Uuid);
    /// Keys typed on the phone.
    fn type_into(&self, session: Uuid, data: &str);
    /// Opens a terminal for a project that has none, as a click on it in the
    /// sidebar does. That runs its setup commands.
    fn open_project(&self, project: Uuid);
    /// Opens a plain shell in the same folder beside this terminal.
    fn split_pane(&self, session: Uuid);
    /// Ends this terminal and what runs in it. The phone has asked its user.
    fn close_pane(&self, session: Uuid);
    /// The same for all terminals of a tab.
    fn close_tab(&self, tab: &str);
    /// Gives the terminal this many rows and columns instead of its pane's;
    /// `None` gives it back to the pane.
    fn fit(&self, session: Uuid, size: Option<(u16, u16)>);
    /// The folder behind a place, if there is one.
    fn folder(&self, place: &Place) -> Option<PathBuf>;
    /// `status()` may be different now.
    fn changed(&self);
    /// A file of the built frontend.
    fn asset(&self, path: &str) -> Option<Asset>;
}

pub struct Shared {
    host: Box<dyn RemoteHost>,
    pairing: Mutex<Pairing>,
    devices: Mutex<Devices>,
    removed: broadcast::Sender<Uuid>,
    /// One entry per connection.
    connected: Mutex<Vec<Uuid>>,
    snapshots: Mutex<HashMap<Uuid, oneshot::Sender<Snapshot>>>,
    tickets: Mutex<files::Tickets>,
}

impl Shared {
    fn new(host: Box<dyn RemoteHost>, devices_file: PathBuf) -> Self {
        Self {
            host,
            pairing: Mutex::default(),
            devices: Mutex::new(Devices::load(devices_file)),
            removed: broadcast::channel(16).0,
            connected: Mutex::default(),
            snapshots: Mutex::default(),
            tickets: Mutex::default(),
        }
    }

    async fn snapshot(&self, session: Uuid, limit: Duration) -> Option<Snapshot> {
        let request = Uuid::new_v4();
        let (tx, rx) = oneshot::channel();
        self.snapshots.lock().unwrap().insert(request, tx);
        self.host.request_snapshot(request, session);
        let snapshot = tokio::time::timeout(limit, rx).await;
        self.snapshots.lock().unwrap().remove(&request);
        snapshot.ok()?.ok()
    }
}

struct Active {
    id: Uuid,
    address: String,
    _stop: watch::Sender<bool>,
    _published: Published,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
    id: Uuid,
    name: String,
    paired_at: String,
    connected: bool,
}

#[derive(Debug, Serialize)]
pub struct RequestStatus {
    id: Uuid,
    name: String,
}

#[derive(Debug, Serialize)]
pub struct Status {
    enabled: bool,
    /// Why it switched itself off.
    problem: Option<String>,
    devices: Vec<DeviceStatus>,
    request: Option<RequestStatus>,
    refused: u32,
}

/// A QR code to pair one phone. `path` is SVG path data in a square of `size`
/// units, quiet zone included.
#[derive(Debug, Serialize)]
pub struct PairingOffer {
    url: String,
    size: usize,
    path: String,
    seconds: u64,
}

struct Inner {
    shared: Arc<Shared>,
    /// Held while starting, so two starts cannot overlap.
    active: Mutex<Option<Active>>,
    problem: Mutex<Option<String>>,
}

pub struct RemoteAccess {
    inner: Arc<Inner>,
    runtime: tokio::runtime::Handle,
}

impl RemoteAccess {
    pub fn new(host: Box<dyn RemoteHost>, devices_file: PathBuf, runtime: tokio::runtime::Handle) -> Self {
        let shared = Arc::new(Shared::new(host, devices_file));
        Self { inner: Arc::new(Inner { shared, active: Mutex::default(), problem: Mutex::default() }), runtime }
    }

    /// Blocks until the address is published or that has failed.
    pub fn start(&self) -> Result<(), String> {
        let result = self.start_inner();
        self.inner.shared.host.changed();
        result
    }

    fn start_inner(&self) -> Result<(), String> {
        let mut active = self.inner.active.lock().unwrap();
        if active.is_some() {
            return Ok(());
        }
        *self.inner.problem.lock().unwrap() = None;
        let name = tailscale::host_name()?;
        // Loopback only, always (ADR-0019, rule 2).
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
            .and_then(|l| l.set_nonblocking(true).map(|()| l))
            .map_err(|e| format!("Could not open a local port: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let id = Uuid::new_v4();
        let inner = Arc::downgrade(&self.inner);
        let published = tailscale::publish(port, move || {
            if let Some(inner) = inner.upgrade() {
                inner.ended(id);
            }
        })?;
        let authority = format!("{name}:{}", tailscale::HTTPS_PORT);
        let (stop, stopped) = watch::channel(false);
        let run = server::Run { shared: Arc::clone(&self.inner.shared), authority: authority.clone(), stop: stopped };
        self.runtime.spawn(async move {
            match tokio::net::TcpListener::from_std(listener) {
                Ok(listener) => server::serve(listener, run).await,
                Err(e) => eprintln!("warning: remote access could not listen: {e}"),
            }
        });
        *active = Some(Active { id, address: format!("https://{authority}/remote"), _stop: stop, _published: published });
        Ok(())
    }

    /// Closes the address, the port and every connection.
    pub fn stop(&self) {
        self.inner.active.lock().unwrap().take();
        self.inner.shared.pairing.lock().unwrap().cancel();
        self.inner.shared.host.changed();
    }

    pub fn status(&self) -> Status {
        let shared = &self.inner.shared;
        let connected = shared.connected.lock().unwrap().clone();
        let devices = shared.devices.lock().unwrap().list().to_vec();
        let pairing = shared.pairing.lock().unwrap();
        // Not `lock`: a start in progress holds it for seconds.
        let enabled = self.inner.active.try_lock().is_ok_and(|a| a.is_some());
        Status {
            enabled,
            problem: self.inner.problem.lock().unwrap().clone(),
            devices: devices
                .into_iter()
                .map(|d| DeviceStatus {
                    connected: connected.contains(&d.id),
                    id: d.id,
                    name: d.name,
                    paired_at: d.paired_at.to_rfc3339(),
                })
                .collect(),
            request: pairing.waiting().map(|(id, name)| RequestStatus { id, name: name.to_string() }),
            refused: pairing.refused(),
        }
    }

    pub fn offer_pairing(&self) -> Result<PairingOffer, String> {
        let address = match &*self.inner.active.lock().unwrap() {
            Some(active) => active.address.clone(),
            None => return Err("Remote access is off.".to_string()),
        };
        let secret = self.inner.shared.pairing.lock().unwrap().offer(Instant::now());
        self.inner.shared.host.changed();
        // In the fragment, which browsers do not send or log.
        let url = format!("{address}#pair={secret}");
        let (size, path) = qr_path(&url)?;
        Ok(PairingOffer { url, size, path, seconds: pairing::LIFETIME.as_secs() })
    }

    pub fn cancel_pairing(&self) {
        self.inner.shared.pairing.lock().unwrap().cancel();
        self.inner.shared.host.changed();
    }

    /// `false` if the phone is no longer waiting.
    pub fn answer_pairing(&self, request: Uuid, accept: bool) -> bool {
        self.inner.shared.pairing.lock().unwrap().answer(request, accept)
    }

    /// Also disconnects it.
    pub fn remove_device(&self, id: Uuid) -> std::io::Result<()> {
        let result = self.inner.shared.devices.lock().unwrap().remove(id);
        let _ = self.inner.shared.removed.send(id);
        self.inner.shared.host.changed();
        result
    }

    pub fn deliver_snapshot(&self, request: Uuid, snapshot: Snapshot) {
        if let Some(waiting) = self.inner.shared.snapshots.lock().unwrap().remove(&request) {
            let _ = waiting.send(snapshot);
        }
    }
}

impl Inner {
    /// Tailscale stopped publishing without having been told to.
    fn ended(&self, id: Uuid) {
        let mut active = self.active.lock().unwrap();
        if active.as_ref().is_some_and(|a| a.id == id) {
            *active = None;
            drop(active);
            *self.problem.lock().unwrap() = Some("Tailscale ended the connection. Remote access is off.".to_string());
            self.shared.pairing.lock().unwrap().cancel();
            self.shared.host.changed();
        }
    }
}

fn qr_path(text: &str) -> Result<(usize, String), String> {
    const QUIET: usize = 4;
    let code = qrcode::QrCode::new(text).map_err(|e| e.to_string())?;
    let width = code.width();
    let mut path = String::new();
    for (i, color) in code.to_colors().into_iter().enumerate() {
        if color == qrcode::Color::Dark {
            path.push_str(&format!("M{} {}h1v1h-1z", i % width + QUIET, i / width + QUIET));
        }
    }
    Ok((width + 2 * QUIET, path))
}
