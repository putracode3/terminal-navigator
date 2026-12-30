//! The HTTP and WebSocket side of remote access (ADR-0019). Every request
//! passes `guard` first; everything that shows a terminal also needs a paired
//! device's token.

use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequest, Path, Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{broadcast, mpsc, watch, OwnedSemaphorePermit, Semaphore};
use tokio::task::JoinSet;
use uuid::Uuid;

use super::files::{self, Incoming, Place, Transfer};
use super::{pairing, Asset, RemoteWorkspace, Shared, Snapshot};
use crate::pty_manager::ViewerEvent;

/// `__Host-` makes browsers insist on Secure, Path=/ and no Domain.
const COOKIE: &str = "__Host-terminal-navigator";
const COOKIE_MAX_AGE_SECS: u32 = 365 * 24 * 60 * 60;
/// Set by Tailscale on requests that came from the internet.
const FUNNEL_HEADER: &str = "tailscale-funnel-request";
const LOGIN_HEADER: &str = "tailscale-user-login";
/// Which page this app serves; a phone that has another one loads it again.
const PAGE_HEADER: &str = "x-page";

/// Open connections at a time, paired or not. Each costs a file descriptor,
/// of which the app's terminals need several.
const MAX_CONNECTIONS: usize = 64;
/// For the phone to finish sending a request.
const REQUEST_TIMEOUT: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 10_000 });

/// Without input for this long, typing locks again (ADR-0019, rule 7).
const TYPING_LIMIT: Duration = Duration::from_millis(if cfg!(test) { 600 } else { 10 * 60 * 1000 });

/// Output batches a phone may lag behind before it gets a new snapshot.
const MAX_LAG: usize = 128;
/// Terminals one phone sees at once: as many as a tab can have panes.
const MAX_VIEWED: usize = 64;
const MAX_MESSAGE_BYTES: usize = 64 * 1024;
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(5);
const RESYNC_PAUSE: Duration = Duration::from_millis(500);
/// For the disk to answer, which one on the network may never do.
const FILES_TIMEOUT: Duration = Duration::from_secs(5);
/// Without a byte for this long, a transfer is given up.
const TRANSFER_SILENCE: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 60_000 });
/// Requests about files one phone may have open.
const MAX_ASKED: usize = 8;
/// Work on a disk that does not answer goes on after it was given up, and
/// each piece of it holds a thread.
const MAX_ON_DISK: usize = 16;
const CHUNK_BYTES: usize = 64 * 1024;
const TICK: Duration = Duration::from_secs(1);
const PING_EVERY: Duration = Duration::from_secs(15);
const SILENCE_LIMIT: Duration = Duration::from_secs(45);

/// One period of remote access being on.
#[derive(Clone)]
pub struct Run {
    pub shared: Arc<Shared>,
    /// Host and port as the phone's browser sees them.
    pub authority: String,
    /// Becomes `true`, or closes, when remote access is switched off.
    pub stop: watch::Receiver<bool>,
}

async fn stopped(mut stop: watch::Receiver<bool>) {
    let _ = stop.wait_for(|stop| *stop).await;
}

/// Accepts a connection only when one of the `MAX_CONNECTIONS` places is free.
struct Limited {
    listener: TcpListener,
    places: Arc<Semaphore>,
}

struct LimitedStream {
    stream: TcpStream,
    _place: OwnedSemaphorePermit,
}

impl axum::serve::Listener for Limited {
    type Io = LimitedStream;
    type Addr = std::net::SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        let Ok(place) = Arc::clone(&self.places).acquire_owned().await else {
            // Only a closed semaphore fails, and this one is never closed.
            return std::future::pending().await;
        };
        let (stream, address) = axum::serve::Listener::accept(&mut self.listener).await;
        (LimitedStream { stream, _place: place }, address)
    }

    fn local_addr(&self) -> io::Result<Self::Addr> {
        self.listener.local_addr()
    }
}

impl AsyncRead for LimitedStream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl AsyncWrite for LimitedStream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

pub async fn serve(listener: TcpListener, run: Run) {
    let listener = Limited { listener, places: Arc::new(Semaphore::new(MAX_CONNECTIONS)) };
    let stop = run.stop.clone();
    tokio::select! {
        _ = stopped(stop) => {}
        _ = async { axum::serve(listener, router(run)).await } => {}
    }
}

fn router(run: Run) -> Router {
    Router::new()
        .route("/", get(|| async { Redirect::to("/remote") }))
        .route("/remote", get(page))
        .route("/_app/{*path}", get(code))
        .route("/favicon.png", get(|s: State<Run>| async move { asset(&s, "/favicon.png") }))
        .route("/remote-icon.png", get(|s: State<Run>| async move { asset(&s, "/remote-icon.png") }))
        .route("/remote.webmanifest", get(|s: State<Run>| async move { asset(&s, "/remote.webmanifest") }))
        .route("/api/me", get(me))
        .route("/api/pair", post(pair))
        .route("/api/ws", get(connect))
        .route("/api/download/{ticket}", get(download))
        .route("/api/upload/{ticket}", post(upload))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_MESSAGE_BYTES))
        .layer(middleware::from_fn_with_state(run.clone(), guard))
        .with_state(run)
}

/// ADR-0019 rules 2 and 5. The Host check stops a web page that points its own
/// domain at 127.0.0.1; the Origin check stops one that calls the real address.
async fn guard(State(run): State<Run>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let text = |name: HeaderName| headers.get(name).and_then(|v| v.to_str().ok());
    let host_ok = text(header::HOST).is_some_and(|h| h.eq_ignore_ascii_case(&run.authority));
    if !host_ok || headers.contains_key(FUNNEL_HEADER) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let needs_origin = request.method() != Method::GET || request.uri().path() == "/api/ws";
    let own_origin = format!("https://{}", run.authority);
    if needs_origin && !text(header::ORIGIN).is_some_and(|o| o.eq_ignore_ascii_case(&own_origin)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    // The page must always match the running app, and nothing here may linger.
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert(HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn asset(run: &Run, path: &str) -> Response {
    match run.shared.host.asset(path) {
        Some(Asset { bytes, mime }) => ([(header::CONTENT_TYPE, mime)], bytes).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn code(State(run): State<Run>, Path(path): Path<String>) -> Response {
    if path.split('/').any(|part| part == "..") {
        return StatusCode::NOT_FOUND.into_response();
    }
    asset(&run, &format!("/_app/{path}"))
}

const INDEX: &str = "/index.html";

async fn page(State(run): State<Run>) -> Response {
    let Some(Asset { bytes, .. }) = run.shared.host.asset(INDEX) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let html = String::from_utf8_lossy(&bytes).into_owned();
    let csp = content_security_policy(&html);
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8".to_string()), (header::CONTENT_SECURITY_POLICY, csp)], html)
        .into_response()
}

/// Allows this app's own files and exactly the inline scripts of its page.
fn content_security_policy(html: &str) -> String {
    let mut scripts = String::new();
    let mut rest = html;
    while let Some(start) = rest.find("<script") {
        rest = &rest[start..];
        let (Some(open), Some(close)) = (rest.find('>'), rest.find("</script>")) else { break };
        if open < close {
            let digest = STANDARD.encode(Sha256::digest(&rest.as_bytes()[open + 1..close]));
            scripts.push_str(&format!(" 'sha256-{digest}'"));
        }
        rest = &rest[close + "</script>".len()..];
    }
    format!(
        "default-src 'none'; script-src 'self'{scripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; \
         font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; \
         frame-ancestors 'none'"
    )
}

fn authenticate(run: &Run, headers: &HeaderMap) -> Option<Uuid> {
    let token = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|pair| pair.trim().strip_prefix(COOKIE)?.strip_prefix('='))?;
    run.shared.devices.lock().unwrap().authenticate(token)
}

async fn me(State(run): State<Run>, headers: HeaderMap) -> Response {
    if authenticate(&run, &headers).is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let id = run.shared.host.asset(INDEX).map(|page| page_id(&page.bytes)).unwrap_or_default();
    (StatusCode::NO_CONTENT, [(PAGE_HEADER, id)]).into_response()
}

/// The page names its scripts by their contents, so it differs with every
/// build in which anything of the frontend does.
fn page_id(page: &[u8]) -> String {
    STANDARD.encode(Sha256::digest(page))
}

#[derive(Deserialize)]
struct PairRequest {
    secret: String,
}

/// Ends a pairing request however the phone's wait for it ends, including the
/// phone hanging up.
struct Waiting<'a>(&'a Shared, Uuid);

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.pairing.lock().unwrap().withdraw(self.1);
        self.0.host.changed();
    }
}

/// Answers only once the user has decided on the desktop.
async fn pair(State(run): State<Run>, headers: HeaderMap, request: Request) -> Response {
    let body = match tokio::time::timeout(REQUEST_TIMEOUT, Json::<PairRequest>::from_request(request, &())).await {
        Ok(Ok(Json(body))) => body,
        Ok(Err(malformed)) => return malformed.into_response(),
        Err(_) => return StatusCode::REQUEST_TIMEOUT.into_response(),
    };
    let shared = &run.shared;
    let name = device_name(&headers);
    let redeemed = shared.pairing.lock().unwrap().redeem(&body.secret, name.clone(), Instant::now());
    shared.host.changed();
    let Some((id, answered)) = redeemed else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let _waiting = Waiting(shared, id);
    let accepted = tokio::select! {
        answer = tokio::time::timeout(pairing::LIFETIME, answered) => matches!(answer, Ok(Ok(true))),
        _ = stopped(run.stop.clone()) => false,
    };
    if !accepted {
        return StatusCode::FORBIDDEN.into_response();
    }
    let added = shared.devices.lock().unwrap().add(name);
    match added {
        Ok(token) => {
            let cookie =
                format!("{COOKIE}={token}; Path=/; Max-Age={COOKIE_MAX_AGE_SECS}; Secure; HttpOnly; SameSite=Strict");
            (StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie)]).into_response()
        }
        Err(e) => {
            eprintln!("warning: could not save the paired device: {e}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

/// What the desktop shows for a phone. Only fixed words and the Tailscale
/// login get through: the rest of the request is the sender's free choice.
fn device_name(headers: &HeaderMap) -> String {
    let text = |name: HeaderName| headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let agent = text(header::USER_AGENT);
    let pick = |known: &[(&'static str, &'static str)], other| {
        known.iter().find(|(mark, _)| agent.contains(mark)).map_or(other, |(_, name)| *name)
    };
    let system = pick(
        &[("Android", "Android"), ("iPhone", "iPhone"), ("iPad", "iPad"), ("Windows", "Windows"), ("Mac OS", "macOS"), ("Linux", "Linux")],
        "Unknown device",
    );
    let browser = pick(
        &[("Firefox", "Firefox"), ("SamsungBrowser", "Samsung Internet"), ("Edg", "Edge"), ("Chrome", "Chrome"), ("Safari", "Safari")],
        "browser",
    );
    let login: String = text(HeaderName::from_static(LOGIN_HEADER)).chars().filter(|c| !c.is_control()).take(80).collect();
    if login.is_empty() {
        format!("{system}, {browser}")
    } else {
        format!("{system}, {browser} ({login})")
    }
}

/// Until this phone may not have files any more, however far a transfer is.
async fn cut_off(run: Run, removed: broadcast::Receiver<Uuid>, device: Uuid) {
    tokio::select! {
        _ = stopped(run.stop) => {}
        _ = was_removed(removed, device) => {}
    }
}

/// FR-30. The ticket says which file; `talk` issued it while typing was on.
async fn download(State(run): State<Run>, Path(ticket): Path<Uuid>, headers: HeaderMap) -> Response {
    // Subscribed before the check, so a removal in between is not missed.
    let removed = run.shared.removed.subscribe();
    let Some(device) = authenticate(&run, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let transfer = run.shared.tickets.lock().unwrap().redeem(ticket, device, Instant::now());
    let Some(Transfer::Download(path)) = transfer else {
        return StatusCode::GONE.into_response();
    };
    let (mime, disposition) = (files::mime(&path), files::disposition(&path));
    let Some(Ok((file, size))) = on_disk(move || files::open(&path)).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let (tx, mut rx) = mpsc::channel(1);
    tokio::spawn(async move {
        tokio::select! {
            _ = cut_off(run, removed, device) => {}
            _ = read_into(tokio::fs::File::from_std(file).take(size), tx) => {}
        }
    });
    // Ending before `size` bytes breaks the connection off, so the phone does
    // not take part of a file for all of it.
    let body = Body::from_stream(stream::poll_fn(move |cx| rx.poll_recv(cx)));
    let headers = [
        (header::CONTENT_TYPE, mime.to_string()),
        (header::CONTENT_LENGTH, size.to_string()),
        (header::CONTENT_DISPOSITION, disposition),
    ];
    (headers, body).into_response()
}

async fn read_into(mut file: impl AsyncRead + Unpin, tx: mpsc::Sender<io::Result<Bytes>>) {
    loop {
        let mut chunk = Vec::with_capacity(CHUNK_BYTES);
        let read = file.read_buf(&mut chunk).await;
        if matches!(read, Ok(0)) {
            return;
        }
        let failed = read.is_err();
        let sent = tx.send_timeout(read.map(|_| Bytes::from(chunk)), TRANSFER_SILENCE).await;
        if failed || sent.is_err() {
            return;
        }
    }
}

#[derive(Serialize)]
struct Uploaded {
    /// Another than asked for if that was taken.
    name: String,
}

async fn upload(State(run): State<Run>, Path(ticket): Path<Uuid>, headers: HeaderMap, body: Body) -> Response {
    let removed = run.shared.removed.subscribe();
    let Some(device) = authenticate(&run, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let transfer = run.shared.tickets.lock().unwrap().redeem(ticket, device, Instant::now());
    let Some(Transfer::Upload { folder, name }) = transfer else {
        return StatusCode::GONE.into_response();
    };
    let size = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
    let Some(size) = size else {
        return StatusCode::LENGTH_REQUIRED.into_response();
    };
    let created = on_disk(move || {
        files::can_receive(&folder, size)?;
        Incoming::create(&folder, &name)
    });
    let received = async {
        let (incoming, file) = created.await.unwrap_or_else(|| Err(io::ErrorKind::TimedOut.into()))?;
        receive(body, tokio::fs::File::from_std(file), size).await?;
        on_disk(move || incoming.finish()).await.unwrap_or_else(|| Err(io::ErrorKind::TimedOut.into()))
    };
    tokio::select! {
        result = received => match result {
            Ok(name) => Json(Uploaded { name }).into_response(),
            Err(e) => upload_error(&e).into_response(),
        },
        _ = cut_off(run.clone(), removed, device) => StatusCode::FORBIDDEN.into_response(),
    }
}

fn upload_error(e: &io::Error) -> StatusCode {
    match e.kind() {
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => StatusCode::INSUFFICIENT_STORAGE,
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => StatusCode::FORBIDDEN,
        io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
        io::ErrorKind::TimedOut => StatusCode::REQUEST_TIMEOUT,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

async fn receive(body: Body, mut file: tokio::fs::File, size: u64) -> io::Result<()> {
    let mut body = body.into_data_stream();
    let mut received = 0;
    while let Some(chunk) = tokio::time::timeout(TRANSFER_SILENCE, body.next()).await.map_err(|_| io::ErrorKind::TimedOut)? {
        let chunk = chunk.map_err(io::Error::other)?;
        received += chunk.len() as u64;
        file.write_all(&chunk).await?;
    }
    if received != size {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    // Only now is it certain that the disk took everything.
    file.flush().await?;
    file.sync_all().await
}

/// `None` if the disk did not answer in time.
async fn on_disk<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    static PLACES: Semaphore = Semaphore::const_new(MAX_ON_DISK);
    let done = async {
        let place = PLACES.acquire().await.ok()?;
        let work = move || {
            let _place = place;
            work()
        };
        tokio::task::spawn_blocking(work).await.ok()
    };
    tokio::time::timeout(FILES_TIMEOUT, done).await.ok()?
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum FromPhone {
    /// The terminals on screen from now on.
    View { sessions: Vec<Uuid> },
    Unlock,
    Lock,
    /// For one of the terminals on screen.
    Input { session: Uuid, data: String },
    /// Rows and columns for one of the terminals on screen; `null` gives it
    /// back. Only one has the phone's size at a time.
    Fit { session: Uuid, size: Option<(u16, u16)> },
    /// Opens a terminal for a project that has none.
    Start { project: Uuid },
    /// Opens a terminal beside one of those on screen.
    Split { session: Uuid },
    /// Closes one of the terminals on screen.
    Close { session: Uuid },
    /// Closes a tab with all its terminals; it need not be on screen.
    CloseTab { tab: String },
    /// What is in a folder. The answer carries the same `request`. `auto`: the
    /// page asks by itself, which does not keep typing unlocked.
    Browse { request: u32, place: Place, hidden: bool, auto: bool },
    /// Asks for a ticket to fetch this file.
    Download { request: u32, path: PathBuf },
    /// Asks for a ticket to send a file with this name into the folder.
    Upload { request: u32, folder: PathBuf, name: String, size: u64 },
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ToPhone<'a> {
    Workspace(&'a RemoteWorkspace),
    Snapshot { session: Uuid, rows: u16, cols: u16, data: &'a str },
    Output { session: Uuid, data: &'a str },
    Resized { session: Uuid, rows: u16, cols: u16 },
    /// The terminal has ended, or was not there.
    Closed { session: Uuid },
    /// The desktop did not deliver its screen in time.
    Unavailable { session: Uuid },
    /// Whether input from this phone is accepted now.
    Typing { on: bool },
    Folder { request: u32, #[serde(flatten)] listing: files::Listing },
    Ticket { request: u32, ticket: Uuid },
    /// Nothing came of a request about files.
    Failed { request: u32, reason: &'static str },
}

async fn connect(State(run): State<Run>, headers: HeaderMap, upgrade: WebSocketUpgrade) -> Response {
    // Subscribed before the check, so a removal in between is not missed.
    let removed = run.shared.removed.subscribe();
    let Some(device) = authenticate(&run, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    upgrade
        .max_message_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            let connection = Connection::new(&run.shared, device);
            // Dropping `talk` closes the connection even while it is stuck
            // sending to a phone that no longer answers.
            tokio::select! {
                _ = stopped(run.stop.clone()) => {}
                _ = was_removed(removed, device) => {}
                _ = talk(&connection, socket) => {}
            }
        })
}

async fn was_removed(mut removed: broadcast::Receiver<Uuid>, device: Uuid) {
    // Falling behind on removals counts as having been removed.
    while matches!(removed.recv().await, Ok(id) if id != device) {}
}

/// Counts as connected for as long as it exists.
struct Connection<'a> {
    shared: &'a Shared,
    device: Uuid,
    id: Uuid,
}

impl<'a> Connection<'a> {
    fn new(shared: &'a Shared, device: Uuid) -> Self {
        shared.connected.lock().unwrap().push(device);
        shared.host.changed();
        Self { shared, device, id: Uuid::new_v4() }
    }
}

impl Drop for Connection<'_> {
    fn drop(&mut self) {
        self.shared.tickets.lock().unwrap().revoke(self.id);
        let mut connected = self.shared.connected.lock().unwrap();
        if let Some(i) = connected.iter().position(|d| *d == self.device) {
            connected.swap_remove(i);
        }
        drop(connected);
        self.shared.host.changed();
    }
}

async fn send(socket: &mut WebSocket, message: Message) -> Result<(), ()> {
    tokio::time::timeout(SEND_TIMEOUT, socket.send(message)).await.map_err(|_| ())?.map_err(|_| ())
}

async fn tell(socket: &mut WebSocket, message: ToPhone<'_>) -> Result<(), ()> {
    let json = serde_json::to_string(&message).map_err(|_| ())?;
    send(socket, Message::text(json)).await
}

/// A terminal a phone is looking at.
struct Viewing {
    session: Uuid,
    events: mpsc::Receiver<ViewerEvent>,
    /// Batches up to this one are already in the snapshot.
    included: u64,
}

/// Moves the terminal the event is from to the end, so that a busy one does
/// not hold up the others.
async fn next_event(viewing: &mut [Viewing]) -> Option<ViewerEvent> {
    std::future::poll_fn(|cx| {
        for i in 0..viewing.len() {
            if let Poll::Ready(event) = viewing[i].events.poll_recv(cx) {
                viewing[i..].rotate_left(1);
                return Poll::Ready(event);
            }
        }
        Poll::Pending
    })
    .await
}

/// Subscribes first and takes the snapshot second, so no output can fall
/// between the two; what is in both is recognised by its number.
async fn view(shared: &Shared, socket: &mut WebSocket, session: Uuid) -> Result<Option<Viewing>, ()> {
    let (tx, events) = mpsc::channel(MAX_LAG);
    // Never waits: a phone that lags too far behind is dropped here.
    if !shared.host.watch(session, Box::new(move |event| tx.try_send(event).is_ok())) {
        tell(socket, ToPhone::Closed { session }).await?;
        return Ok(None);
    }
    let Some(Snapshot { data, rows, cols, seq }) = shared.snapshot(session, SNAPSHOT_TIMEOUT).await else {
        tell(socket, ToPhone::Unavailable { session }).await?;
        return Ok(None);
    };
    tell(socket, ToPhone::Snapshot { session, rows, cols, data: &data }).await?;
    Ok(Some(Viewing { session, events, included: seq }))
}

/// The terminal that has this phone's size. Dropping it gives the size back,
/// so that happens however the connection ends.
struct Fitted<'a>(&'a Shared, Uuid);

impl Drop for Fitted<'_> {
    fn drop(&mut self) {
        self.0.host.fit(self.1, None);
    }
}

const ROWS: std::ops::RangeInclusive<u16> = 2..=500;
const COLS: std::ops::RangeInclusive<u16> = 10..=500;

/// Whether one connection may type, and since when it has not.
#[derive(Default)]
struct Typing(Option<Instant>);

impl Typing {
    fn allowed(&self) -> bool {
        self.0.is_some_and(|last| last.elapsed() < TYPING_LIMIT)
    }

    fn expired(&self) -> bool {
        self.0.is_some() && !self.allowed()
    }
}

fn reason(e: &io::Error) -> &'static str {
    match e.kind() {
        io::ErrorKind::PermissionDenied => "denied",
        io::ErrorKind::NotFound => "missing",
        io::ErrorKind::StorageFull => "full",
        _ => "failed",
    }
}

/// What came of a request about files. A ticket is only issued when the
/// answer is sent, as typing may have been locked meanwhile.
enum Asked {
    Answer(ToPhone<'static>),
    Allowed { request: u32, transfer: Transfer },
}

impl Asked {
    async fn on_disk(request: u32, work: impl FnOnce() -> io::Result<Asked> + Send + 'static) -> Self {
        let reason = match on_disk(work).await {
            Some(Ok(asked)) => return asked,
            Some(Err(e)) => reason(&e),
            None => "failed",
        };
        Asked::Answer(ToPhone::Failed { request, reason })
    }
}

async fn talk(connection: &Connection<'_>, mut socket: WebSocket) -> Result<(), ()> {
    let shared = connection.shared;
    let mut typing = Typing::default();
    // Only while typing is unlocked: it changes the desktop's terminal.
    let mut fitted: Option<Fitted> = None;
    let mut viewing: Vec<Viewing> = Vec::new();
    let mut told: Option<RemoteWorkspace> = None;
    let mut tick = tokio::time::interval(TICK);
    let mut heard = Instant::now();
    let mut pinged = Instant::now();
    // Not awaited here: a slow disk must not hold up the terminals.
    let mut asked: JoinSet<Asked> = JoinSet::new();
    loop {
        tokio::select! {
            message = socket.recv() => {
                heard = Instant::now();
                match message.ok_or(())?.map_err(|_| ())? {
                    Message::Text(text) => match serde_json::from_str(&text) {
                        Ok(FromPhone::View { sessions }) if sessions.len() <= MAX_VIEWED => {
                            if fitted.as_ref().is_some_and(|f| !sessions.contains(&f.1)) {
                                fitted = None;
                            }
                            viewing.retain(|v| sessions.contains(&v.session));
                            for session in sessions {
                                if !viewing.iter().any(|v| v.session == session) {
                                    viewing.extend(view(shared, &mut socket, session).await?);
                                }
                            }
                        }
                        Ok(FromPhone::Unlock) => {
                            typing = Typing(Some(Instant::now()));
                            tell(&mut socket, ToPhone::Typing { on: true }).await?;
                        }
                        Ok(FromPhone::Lock) => {
                            typing = Typing::default();
                            fitted = None;
                            shared.tickets.lock().unwrap().revoke(connection.id);
                            tell(&mut socket, ToPhone::Typing { on: false }).await?;
                        }
                        Ok(FromPhone::Input { session, data }) if typing.allowed() => {
                            typing = Typing(Some(Instant::now()));
                            if viewing.iter().any(|v| v.session == session) {
                                shared.host.type_into(session, &data);
                            }
                        }
                        Ok(FromPhone::Start { project }) if typing.allowed() => {
                            typing = Typing(Some(Instant::now()));
                            shared.host.open_project(project);
                        }
                        Ok(FromPhone::Split { session }) if typing.allowed() => {
                            typing = Typing(Some(Instant::now()));
                            // The phone shows all panes of a tab, up to this many.
                            if viewing.len() < MAX_VIEWED && viewing.iter().any(|v| v.session == session) {
                                shared.host.split_pane(session);
                            }
                        }
                        Ok(FromPhone::Close { session }) if typing.allowed() => {
                            typing = Typing(Some(Instant::now()));
                            if viewing.iter().any(|v| v.session == session) {
                                shared.host.close_pane(session);
                            }
                        }
                        Ok(FromPhone::CloseTab { tab }) if typing.allowed() => {
                            typing = Typing(Some(Instant::now()));
                            if shared.host.workspace().tabs.iter().any(|t| t.id == tab) {
                                shared.host.close_tab(&tab);
                            }
                        }
                        Ok(
                            FromPhone::Browse { request, .. }
                            | FromPhone::Download { request, .. }
                            | FromPhone::Upload { request, .. },
                        ) if typing.allowed() && asked.len() >= MAX_ASKED => {
                            tell(&mut socket, ToPhone::Failed { request, reason: "failed" }).await?;
                        }
                        Ok(FromPhone::Browse { request, place, hidden, auto }) if typing.allowed() => {
                            if !auto {
                                typing = Typing(Some(Instant::now()));
                            }
                            let folder = shared.host.folder(&place);
                            asked.spawn(Asked::on_disk(request, move || {
                                let listing = files::list(&folder.ok_or(io::ErrorKind::NotFound)?, hidden)?;
                                Ok(Asked::Answer(ToPhone::Folder { request, listing }))
                            }));
                        }
                        // The file is tried first: a browser says little about
                        // a failed download.
                        Ok(FromPhone::Download { request, path }) if typing.allowed() => {
                            typing = Typing(Some(Instant::now()));
                            asked.spawn(Asked::on_disk(request, move || {
                                files::open(&path)?;
                                Ok(Asked::Allowed { request, transfer: Transfer::Download(path) })
                            }));
                        }
                        // Does not keep typing unlocked: with several files the
                        // page asks for one after the other by itself. Checked
                        // first, as a browser may miss the answer to a large
                        // upload.
                        Ok(FromPhone::Upload { request, folder, name, size }) if typing.allowed() => {
                            asked.spawn(Asked::on_disk(request, move || {
                                if !files::is_file_name(&name) {
                                    return Err(io::ErrorKind::InvalidInput.into());
                                }
                                files::can_receive(&folder, size)?;
                                Ok(Asked::Allowed { request, transfer: Transfer::Upload { folder, name } })
                            }));
                        }
                        Ok(FromPhone::Fit { session, size: None }) => {
                            if fitted.as_ref().is_some_and(|f| f.1 == session) {
                                fitted = None;
                            }
                        }
                        Ok(FromPhone::Fit { session, size: Some((rows, cols)) }) if typing.allowed() => {
                            if viewing.iter().any(|v| v.session == session) {
                                if fitted.as_ref().is_none_or(|f| f.1 != session) {
                                    fitted = Some(Fitted(shared, session));
                                }
                                let size = (rows.clamp(*ROWS.start(), *ROWS.end()), cols.clamp(*COLS.start(), *COLS.end()));
                                shared.host.fit(session, Some(size));
                            }
                        }
                        // More than any tab has panes.
                        Ok(FromPhone::View { .. }) => return Err(()),
                        Ok(
                            FromPhone::Input { .. }
                            | FromPhone::Fit { .. }
                            | FromPhone::Start { .. }
                            | FromPhone::Split { .. }
                            | FromPhone::Close { .. }
                            | FromPhone::CloseTab { .. }
                            | FromPhone::Browse { .. }
                            | FromPhone::Download { .. }
                            | FromPhone::Upload { .. },
                        ) => {
                            typing = Typing::default();
                            fitted = None;
                            tell(&mut socket, ToPhone::Typing { on: false }).await?;
                        }
                        Err(_) => return Err(()),
                    },
                    Message::Close(_) => return Ok(()),
                    _ => {}
                }
            }
            event = next_event(&mut viewing) => {
                let Some(&Viewing { session, included, .. }) = viewing.last() else { continue };
                match event {
                    Some(ViewerEvent::Output { seq, text }) if seq > included => {
                        tell(&mut socket, ToPhone::Output { session, data: &text }).await?;
                    }
                    Some(ViewerEvent::Output { .. }) => {}
                    Some(ViewerEvent::Resized { rows, cols }) => {
                        tell(&mut socket, ToPhone::Resized { session, rows, cols }).await?;
                    }
                    // Lagged too far behind, or the terminal ended: a fresh
                    // look tells which.
                    None => {
                        viewing.pop();
                        tokio::time::sleep(RESYNC_PAUSE).await;
                        viewing.extend(view(shared, &mut socket, session).await?);
                    }
                }
            }
            // Locked meanwhile: the phone knows, and gets nothing.
            Some(Ok(answer)) = asked.join_next() => if typing.allowed() {
                let answer = match answer {
                    Asked::Answer(answer) => answer,
                    Asked::Allowed { request, transfer } => {
                        let ticket = shared.tickets.lock().unwrap().issue(connection.device, connection.id, transfer, Instant::now());
                        ToPhone::Ticket { request, ticket }
                    }
                };
                tell(&mut socket, answer).await?;
            },
            _ = tick.tick() => {
                if heard.elapsed() > SILENCE_LIMIT {
                    return Err(());
                }
                if pinged.elapsed() > PING_EVERY {
                    pinged = Instant::now();
                    send(&mut socket, Message::Ping(Default::default())).await?;
                }
                if typing.expired() {
                    typing = Typing::default();
                    fitted = None;
                    shared.tickets.lock().unwrap().revoke(connection.id);
                    tell(&mut socket, ToPhone::Typing { on: false }).await?;
                }
                let workspace = shared.host.workspace();
                if told.as_ref() != Some(&workspace) {
                    tell(&mut socket, ToPhone::Workspace(&workspace)).await?;
                    told = Some(workspace);
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "server_tests.rs"]
mod tests;
