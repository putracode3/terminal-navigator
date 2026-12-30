//! Against a real server on a loopback port, with a stand-in for the desktop.

use std::sync::Mutex;

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error as WsError, Message as WsMessage};
use tokio_tungstenite::WebSocketStream;

use super::super::{RemoteHost, RemoteLayout, RemotePane, RemoteTab, Shared};
use super::*;
use crate::pty_manager::Viewer;

const AUTHORITY: &str = "laptop.tail1.ts.net:8443";
const ORIGIN: &str = "https://laptop.tail1.ts.net:8443";
const PAGE: &str = "<html><script>boot()</script></html>";

#[derive(Default)]
struct Desktop {
    viewers: Mutex<Vec<Viewer>>,
    requests: Mutex<Vec<Uuid>>,
    ended: Mutex<bool>,
    typed: Mutex<Vec<(Uuid, String)>>,
    sizes: Mutex<Vec<(Uuid, Option<(u16, u16)>)>>,
    /// Terminals besides the fixture's own.
    more: Mutex<Vec<Uuid>>,
    opened: Mutex<Vec<Uuid>>,
    split: Mutex<Vec<Uuid>>,
    closed: Mutex<Vec<Uuid>>,
    closed_tabs: Mutex<Vec<String>>,
    /// Where the fixture's terminal is.
    folder: Mutex<Option<std::path::PathBuf>>,
}

struct Host(Arc<Desktop>, Uuid);

impl RemoteHost for Host {
    fn workspace(&self) -> RemoteWorkspace {
        let root = RemoteLayout::Pane(RemotePane { session: self.1.to_string(), folder: "mty".into(), status: None });
        let tabs = vec![RemoteTab { id: "tab".into(), name: "Home".into(), project: None, root }];
        RemoteWorkspace { tabs, projects: vec![] }
    }
    fn open_project(&self, project: Uuid) {
        self.0.opened.lock().unwrap().push(project);
    }
    fn split_pane(&self, session: Uuid) {
        self.0.split.lock().unwrap().push(session);
    }
    fn close_pane(&self, session: Uuid) {
        self.0.closed.lock().unwrap().push(session);
    }
    fn close_tab(&self, tab: &str) {
        self.0.closed_tabs.lock().unwrap().push(tab.into());
    }
    fn watch(&self, session: Uuid, viewer: Viewer) -> bool {
        if (session != self.1 && !self.0.more.lock().unwrap().contains(&session)) || *self.0.ended.lock().unwrap() {
            return false;
        }
        self.0.viewers.lock().unwrap().push(viewer);
        true
    }
    fn request_snapshot(&self, request: Uuid, _session: Uuid) {
        self.0.requests.lock().unwrap().push(request);
    }
    fn folder(&self, place: &Place) -> Option<std::path::PathBuf> {
        match place {
            Place::Folder(path) => Some(path.clone()),
            Place::Pane(session) if *session != self.1 => None,
            _ => self.0.folder.lock().unwrap().clone(),
        }
    }
    fn changed(&self) {}
    fn fit(&self, session: Uuid, size: Option<(u16, u16)>) {
        self.0.sizes.lock().unwrap().push((session, size));
    }
    fn type_into(&self, session: Uuid, data: &str) {
        self.0.typed.lock().unwrap().push((session, data.into()));
    }
    fn asset(&self, path: &str) -> Option<Asset> {
        // Like Tauri's resolver, which answers unknown paths with the page.
        (path != "/remote-icon.png").then(|| Asset { bytes: PAGE.into(), mime: "text/html".into() })
    }
}

impl Desktop {
    fn typed(&self) -> Vec<(Uuid, String)> {
        self.typed.lock().unwrap().clone()
    }

    fn emit(&self, event: ViewerEvent) {
        self.viewers.lock().unwrap().retain_mut(|v| v(event.clone()));
    }

    async fn answer_snapshot(&self, shared: &Shared, data: &str, seq: u64) {
        let request = eventually(|| self.requests.lock().unwrap().pop()).await;
        let waiting = shared.snapshots.lock().unwrap().remove(&request).unwrap();
        assert!(waiting.send(Snapshot { data: data.into(), rows: 24, cols: 80, seq }).is_ok());
    }
}

async fn eventually<T>(mut check: impl FnMut() -> Option<T>) -> T {
    for _ in 0..1000 {
        if let Some(value) = check() {
            return value;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("did not happen in time");
}

struct Fixture {
    shared: Arc<Shared>,
    desktop: Arc<Desktop>,
    session: Uuid,
    port: u16,
    stop: Option<watch::Sender<bool>>,
    _dir: tempfile::TempDir,
}

type Phone = WebSocketStream<TcpStream>;

impl Fixture {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let (desktop, session) = (Arc::new(Desktop::default()), Uuid::new_v4());
        let host = Box::new(Host(Arc::clone(&desktop), session));
        let shared = Arc::new(Shared::new(host, dir.path().join("remote.json")));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (stop, stopped) = watch::channel(false);
        let run = Run { shared: Arc::clone(&shared), authority: AUTHORITY.into(), stop: stopped };
        tokio::spawn(serve(listener, run));
        Self { shared, desktop, session, port, stop: Some(stop), _dir: dir }
    }

    async fn request(&self, head: &str, body: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).await.unwrap();
        let request =
            format!("{head}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        response
    }

    async fn get(&self, path: &str) -> String {
        self.request(&format!("GET {path} HTTP/1.1\r\nHost: {AUTHORITY}"), "").await
    }

    async fn pair(&self, secret: &str) -> String {
        let head = format!("POST /api/pair HTTP/1.1\r\nHost: {AUTHORITY}\r\nOrigin: {ORIGIN}\r\nUser-Agent: Mozilla (Linux; Android 15) Chrome/140 Safari");
        self.request(&head, &format!(r#"{{"secret":"{secret}"}}"#)).await
    }

    fn offer(&self) -> String {
        self.shared.pairing.lock().unwrap().offer(Instant::now())
    }

    fn paired(&self) -> String {
        self.shared.devices.lock().unwrap().add("Phone".into()).unwrap()
    }

    async fn connect_as(&self, token: &str, origin: &str) -> Result<Phone, WsError> {
        let mut request = format!("ws://{AUTHORITY}/api/ws").into_client_request().unwrap();
        request.headers_mut().insert("origin", origin.parse().unwrap());
        request.headers_mut().insert("cookie", format!("a=b; {COOKIE}={token}").parse().unwrap());
        let stream = TcpStream::connect(("127.0.0.1", self.port)).await.unwrap();
        tokio_tungstenite::client_async(request, stream).await.map(|(phone, _)| phone)
    }

    async fn phone(&self) -> Phone {
        self.connect_as(&self.paired(), ORIGIN).await.unwrap()
    }

    /// A phone already looking at the terminal, whose screen says `data`.
    async fn viewing(&self, data: &str, seq: u64) -> Phone {
        let mut phone = self.phone().await;
        assert_eq!(next(&mut phone).await["type"], "workspace");
        open(&mut phone, self.session).await;
        self.desktop.answer_snapshot(&self.shared, data, seq).await;
        assert_eq!(next(&mut phone).await["data"], data);
        phone
    }
}

async fn recv(phone: &mut Phone) -> Option<Result<WsMessage, WsError>> {
    tokio::time::timeout(Duration::from_secs(5), phone.next()).await.expect("no message in time")
}

async fn next(phone: &mut Phone) -> serde_json::Value {
    match recv(phone).await {
        Some(Ok(WsMessage::Text(text))) => serde_json::from_str(&text).unwrap(),
        other => panic!("expected a message, got {other:?}"),
    }
}

async fn assert_disconnected(phone: &mut Phone) {
    match recv(phone).await {
        None | Some(Err(_)) | Some(Ok(WsMessage::Close(_))) => {}
        other => panic!("still connected: {other:?}"),
    }
}

async fn open(phone: &mut Phone, session: Uuid) {
    view_all(phone, &[session]).await;
}

async fn view_all(phone: &mut Phone, sessions: &[Uuid]) {
    say(phone, &serde_json::json!({"type": "view", "sessions": sessions}).to_string()).await;
}

async fn input(phone: &mut Phone, session: Uuid, data: &str) {
    say(phone, &serde_json::json!({"type": "input", "session": session, "data": data}).to_string()).await;
}

async fn fit(phone: &mut Phone, session: Uuid, size: Option<(u16, u16)>) {
    say(phone, &serde_json::json!({"type": "fit", "session": session, "size": size}).to_string()).await;
}

async fn say(phone: &mut Phone, text: &str) {
    phone.send(WsMessage::text(text)).await.unwrap();
}

fn output(seq: u64, text: &str) -> ViewerEvent {
    ViewerEvent::Output { seq, text: text.into() }
}

#[tokio::test]
async fn refuses_a_foreign_host_and_anything_from_the_internet() {
    let f = Fixture::new().await;
    assert!(f.get("/remote").await.starts_with("HTTP/1.1 200"));
    for head in [
        "GET /remote HTTP/1.1\r\nHost: evil.example".to_string(),
        format!("GET /remote HTTP/1.1\r\nHost: 127.0.0.1:{}", f.port),
        format!("GET /remote HTTP/1.1\r\nHost: {AUTHORITY}\r\nTailscale-Funnel-Request: ?1"),
    ] {
        assert!(f.request(&head, "").await.starts_with("HTTP/1.1 403"), "{head}");
    }
}

#[tokio::test]
async fn refuses_a_foreign_or_missing_origin() {
    let f = Fixture::new().await;
    let secret = f.offer();
    for origin in ["", "\r\nOrigin: https://evil.example", "\r\nOrigin: null"] {
        let head = format!("POST /api/pair HTTP/1.1\r\nHost: {AUTHORITY}{origin}");
        assert!(f.request(&head, &format!(r#"{{"secret":"{secret}"}}"#)).await.starts_with("HTTP/1.1 403"));
    }
    assert!(f.shared.pairing.lock().unwrap().waiting().is_none());
    assert!(f.connect_as(&f.paired(), "https://evil.example").await.is_err());
}

#[tokio::test]
async fn an_unpaired_phone_gets_the_page_but_nothing_else() {
    let f = Fixture::new().await;
    assert!(f.get("/api/me").await.starts_with("HTTP/1.1 401"));
    assert!(f.connect_as("wrong", ORIGIN).await.is_err());
    assert!(f.get("/_app/../remote.json").await.starts_with("HTTP/1.1 404"));
}

#[tokio::test]
async fn a_paired_phone_hears_which_page_is_current() {
    let f = Fixture::new().await;
    assert!(!f.get("/api/me").await.contains(PAGE_HEADER));
    let token = f.paired();
    let head = format!("GET /api/me HTTP/1.1\r\nHost: {AUTHORITY}\r\nCookie: {COOKIE}={token}");
    let answer = f.request(&head, "").await;
    assert!(answer.starts_with("HTTP/1.1 204"));
    assert!(answer.contains(&format!("{PAGE_HEADER}: {}", page_id(PAGE.as_bytes()))));
    assert_ne!(page_id(PAGE.as_bytes()), page_id(b"another build"));
}

#[tokio::test]
async fn the_page_may_run_only_its_own_scripts() {
    let f = Fixture::new().await;
    let page = f.get("/remote").await;
    let digest = STANDARD.encode(Sha256::digest("boot()"));
    assert!(page.contains(&format!("script-src 'self' 'sha256-{digest}';")), "{page}");
    assert!(page.contains("cache-control: no-store"));
}

#[tokio::test]
async fn pairing_waits_for_the_desktop_and_then_lets_the_phone_in() {
    let f = Fixture::new().await;
    let secret = f.offer();
    let desktop = async {
        let id = eventually(|| {
            let pairing = f.shared.pairing.lock().unwrap();
            pairing.waiting().map(|(id, name)| {
                assert_eq!(name, "Android, Chrome");
                id
            })
        })
        .await;
        assert!(f.shared.devices.lock().unwrap().list().is_empty(), "not before the answer");
        assert!(f.shared.pairing.lock().unwrap().answer(id, true));
    };
    let (response, ()) = tokio::join!(f.pair(&secret), desktop);
    assert!(response.starts_with("HTTP/1.1 204"), "{response}");
    for attribute in ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"] {
        assert!(response.contains(attribute), "{attribute}");
    }
    let token = response.split(&format!("{COOKIE}=")).nth(1).unwrap().split(';').next().unwrap();
    assert!(f.connect_as(token, ORIGIN).await.is_ok());
}

#[tokio::test]
async fn a_declined_or_wrongly_guessed_pairing_gives_nothing() {
    let f = Fixture::new().await;
    let secret = f.offer();
    assert!(f.pair("guess").await.starts_with("HTTP/1.1 403"));
    let decline = async {
        let id = eventually(|| f.shared.pairing.lock().unwrap().waiting().map(|(id, _)| id)).await;
        f.shared.pairing.lock().unwrap().answer(id, false);
    };
    let (response, ()) = tokio::join!(f.pair(&secret), decline);
    assert!(response.starts_with("HTTP/1.1 403"));
    assert!(!response.contains(COOKIE));
    assert!(f.shared.devices.lock().unwrap().list().is_empty());
}

#[tokio::test]
async fn a_phone_that_hangs_up_stops_asking() {
    let f = Fixture::new().await;
    let secret = f.offer();
    let _ = tokio::time::timeout(Duration::from_millis(300), f.pair(&secret)).await;
    eventually(|| f.shared.pairing.lock().unwrap().waiting().is_none().then_some(())).await;
}

#[tokio::test]
async fn output_continues_exactly_where_the_snapshot_ends() {
    let f = Fixture::new().await;
    let mut phone = f.phone().await;
    let workspace = next(&mut phone).await;
    assert_eq!(workspace["tabs"][0]["root"]["folder"], "mty");
    open(&mut phone, f.session).await;
    eventually(|| (!f.desktop.requests.lock().unwrap().is_empty()).then_some(())).await;
    // Arrives while the desktop is still making the snapshot, which has it.
    f.desktop.emit(output(7, "seven"));
    f.desktop.emit(output(8, "eight"));
    f.desktop.answer_snapshot(&f.shared, "screen after seven", 7).await;

    let snapshot = next(&mut phone).await;
    assert_eq!((&snapshot["type"], &snapshot["cols"]), (&"snapshot".into(), &80.into()));
    assert_eq!(next(&mut phone).await["data"], "eight");
    f.desktop.emit(ViewerEvent::Resized { rows: 30, cols: 100 });
    assert_eq!(next(&mut phone).await["cols"], 100);
}

#[tokio::test]
async fn a_phone_that_fell_behind_gets_a_new_snapshot() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("old", 0).await;
    // More than fits, in one go, so the connection cannot drain it in between.
    for seq in 1..=(MAX_LAG as u64 + 10) {
        f.desktop.emit(output(seq, "x"));
    }
    f.desktop.answer_snapshot(&f.shared, "new", 500).await;
    loop {
        let message = next(&mut phone).await;
        if message["type"] == "snapshot" {
            assert_eq!(message["data"], "new");
            break;
        }
    }
}

#[tokio::test]
async fn says_when_a_terminal_has_ended_or_never_existed() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("screen", 0).await;
    *f.desktop.ended.lock().unwrap() = true;
    f.desktop.viewers.lock().unwrap().clear();
    assert_eq!(next(&mut phone).await["type"], "closed");
    open(&mut phone, Uuid::new_v4()).await;
    assert_eq!(next(&mut phone).await["type"], "closed");
}

#[tokio::test]
async fn removing_a_device_or_switching_off_disconnects_at_once() {
    let mut f = Fixture::new().await;
    let mut removed = f.viewing("screen", 0).await;
    let mut other = f.phone().await;
    next(&mut other).await;
    let id = f.shared.devices.lock().unwrap().list()[0].id;
    f.shared.devices.lock().unwrap().remove(id).unwrap();
    f.shared.removed.send(id).unwrap();
    assert_disconnected(&mut removed).await;
    eventually(|| (f.shared.connected.lock().unwrap().len() == 1).then_some(())).await;

    drop(f.stop.take());
    assert_disconnected(&mut other).await;
    eventually(|| f.shared.connected.lock().unwrap().is_empty().then_some(())).await;
    assert!(TcpStream::connect(("127.0.0.1", f.port)).await.is_err(), "no socket while off");
}

/// Typing is a later step; until then nothing a phone sends may reach a shell.
#[tokio::test]
async fn an_unknown_message_ends_the_connection() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("screen", 0).await;
    say(&mut phone, r#"{"type":"resize","rows":1}"#).await;
    assert_disconnected(&mut phone).await;
}

#[tokio::test]
async fn every_answer_carries_a_content_security_policy() {
    let f = Fixture::new().await;
    for path in ["/_app/missing", "/favicon.png", "/api/me", "/remote"] {
        assert!(f.get(path).await.contains("content-security-policy: default-src 'none'"), "{path}");
    }
}

/// Each connection costs the app a file descriptor, which its terminals need.
#[tokio::test]
async fn strangers_cannot_open_connections_without_limit() {
    let f = Fixture::new().await;
    let mut idle = Vec::new();
    for _ in 0..MAX_CONNECTIONS {
        idle.push(TcpStream::connect(("127.0.0.1", f.port)).await.unwrap());
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(tokio::time::timeout(Duration::from_millis(400), f.get("/remote")).await.is_err(), "over the limit");
    idle.pop();
    let answer = tokio::time::timeout(Duration::from_secs(5), f.get("/remote")).await.unwrap();
    assert!(answer.starts_with("HTTP/1.1 200"));
}

#[tokio::test]
async fn an_unfinished_request_is_given_up() {
    let f = Fixture::new().await;
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).await.unwrap();
    let head = format!("POST /api/pair HTTP/1.1\r\nHost: {AUTHORITY}\r\nOrigin: {ORIGIN}\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{{");
    stream.write_all(head.as_bytes()).await.unwrap();
    let mut answer = [0; 12];
    tokio::time::timeout(Duration::from_secs(3), stream.read_exact(&mut answer)).await.expect("given up").unwrap();
    assert_eq!(&answer, b"HTTP/1.1 408");
}

/// ADR-0019, rule 7.
#[tokio::test]
async fn a_phone_types_only_after_unlocking() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("$ ", 0).await;
    input(&mut phone, f.session, "rm -rf x\r").await;
    assert_eq!(next(&mut phone).await, serde_json::json!({"type": "typing", "on": false}));
    assert!(f.desktop.typed().is_empty());

    say(&mut phone, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut phone).await, serde_json::json!({"type": "typing", "on": true}));
    input(&mut phone, f.session, "ls\r").await;
    eventually(|| (f.desktop.typed() == [(f.session, "ls\r".to_string())]).then_some(())).await;

    say(&mut phone, r#"{"type":"lock"}"#).await;
    assert_eq!(next(&mut phone).await["on"], false);
    input(&mut phone, f.session, "more").await;
    assert_eq!(next(&mut phone).await["on"], false);
    assert_eq!(f.desktop.typed().len(), 1);
}

#[tokio::test]
async fn typing_locks_again_without_input() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("$ ", 0).await;
    say(&mut phone, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut phone).await["on"], true);
    // Input in between starts the time again.
    for _ in 0..3 {
        tokio::time::sleep(TYPING_LIMIT * 2 / 3).await;
        input(&mut phone, f.session, "a").await;
    }
    eventually(|| (f.desktop.typed().len() == 3).then_some(())).await;
    // The phone is told without having to ask.
    assert_eq!(next(&mut phone).await, serde_json::json!({"type": "typing", "on": false}));
    input(&mut phone, f.session, "late").await;
    assert_eq!(next(&mut phone).await["on"], false);
    assert_eq!(f.desktop.typed().len(), 3);
}

#[tokio::test]
async fn unlocking_counts_for_one_connection_and_the_terminals_on_screen() {
    let f = Fixture::new().await;
    let mut unlocked = f.viewing("$ ", 0).await;
    say(&mut unlocked, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut unlocked).await["on"], true);
    let mut other = f.viewing("$ ", 0).await;
    input(&mut other, f.session, "no").await;
    assert_eq!(next(&mut other).await["on"], false);

    view_all(&mut unlocked, &[]).await;
    input(&mut unlocked, f.session, "nowhere").await;
    say(&mut unlocked, r#"{"type":"lock"}"#).await;
    assert_eq!(next(&mut unlocked).await["on"], false);
    assert!(f.desktop.typed().is_empty());
}

impl Fixture {
    /// Every size the desktop has been asked for, once there are `count`.
    async fn sizes(&self, count: usize) -> Vec<Option<(u16, u16)>> {
        eventually(|| {
            let sizes = self.desktop.sizes.lock().unwrap();
            assert!(sizes.len() <= count, "{sizes:?}");
            assert!(sizes.iter().all(|(session, _)| *session == self.session));
            (sizes.len() == count).then(|| sizes.iter().map(|(_, size)| *size).collect())
        })
        .await
    }

    /// A phone that may type and whose size the terminal has.
    async fn fitted(&self) -> Phone {
        let mut phone = self.viewing("$ ", 0).await;
        say(&mut phone, r#"{"type":"unlock"}"#).await;
        assert_eq!(next(&mut phone).await["on"], true);
        fit(&mut phone, self.session, Some((30, 45))).await;
        assert_eq!(self.sizes(1).await, [Some((30, 45))]);
        phone
    }
}

#[tokio::test]
async fn a_phone_resizes_a_terminal_only_after_unlocking() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("$ ", 0).await;
    fit(&mut phone, f.session, Some((30, 45))).await;
    assert_eq!(next(&mut phone).await, serde_json::json!({"type": "typing", "on": false}));
    assert!(f.desktop.sizes.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_terminal_gets_its_size_back_when_the_phone_is_done_with_it() {
    // By asking, locking, leaving the terminal, and waiting without input.
    for end in ["fit", "lock", "leave", "wait"] {
        let f = Fixture::new().await;
        let mut phone = f.fitted().await;
        match end {
            "fit" => fit(&mut phone, f.session, None).await,
            "lock" => say(&mut phone, r#"{"type":"lock"}"#).await,
            "leave" => view_all(&mut phone, &[]).await,
            _ => input(&mut phone, f.session, "a").await,
        }
        assert_eq!(f.sizes(2).await[1], None, "{end}");
    }
    let f = Fixture::new().await;
    let phone = f.fitted().await;
    drop(phone);
    assert_eq!(f.sizes(2).await[1], None, "hanging up");

    let mut f = Fixture::new().await;
    let _phone = f.fitted().await;
    drop(f.stop.take());
    assert_eq!(f.sizes(2).await[1], None, "switching off");
}

#[tokio::test]
async fn a_new_size_replaces_the_old_one_and_stays_within_reason() {
    let f = Fixture::new().await;
    let mut phone = f.fitted().await;
    fit(&mut phone, f.session, Some((15, 45))).await;
    fit(&mut phone, f.session, Some((0, 65535))).await;
    assert_eq!(f.sizes(3).await[1..], [Some((15, 45)), Some((2, 500))]);
}

#[tokio::test]
async fn a_phone_sees_and_uses_several_terminals_at_once() {
    let f = Fixture::new().await;
    let second = Uuid::new_v4();
    f.desktop.more.lock().unwrap().push(second);
    let mut phone = f.viewing("one", 0).await;
    // The first stays as it is: only the new one is sent whole.
    view_all(&mut phone, &[f.session, second]).await;
    f.desktop.answer_snapshot(&f.shared, "two", 0).await;
    let message = next(&mut phone).await;
    assert_eq!((message["session"].as_str(), message["data"].as_str()), (Some(second.to_string().as_str()), Some("two")));

    f.desktop.emit(output(1, "x"));
    let mut from = [next(&mut phone).await["session"].clone(), next(&mut phone).await["session"].clone()];
    from.sort_by_key(|s| s != &serde_json::json!(f.session));
    assert_eq!(from, [serde_json::json!(f.session), serde_json::json!(second)]);

    say(&mut phone, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut phone).await["on"], true);
    input(&mut phone, second, "b").await;
    input(&mut phone, f.session, "a").await;
    view_all(&mut phone, &[f.session]).await;
    input(&mut phone, second, "off screen").await;
    input(&mut phone, f.session, "c").await;
    let expected = [(second, "b"), (f.session, "a"), (f.session, "c")].map(|(s, d)| (s, d.to_string()));
    eventually(|| (f.desktop.typed().len() == 3).then_some(())).await;
    assert_eq!(f.desktop.typed(), expected);
}

#[tokio::test]
async fn only_one_terminal_has_the_phones_size() {
    let f = Fixture::new().await;
    let second = Uuid::new_v4();
    f.desktop.more.lock().unwrap().push(second);
    let mut phone = f.fitted().await;
    view_all(&mut phone, &[f.session, second]).await;
    f.desktop.answer_snapshot(&f.shared, "two", 0).await;
    next(&mut phone).await;
    fit(&mut phone, second, Some((20, 40))).await;
    // Not the one that has it: changes nothing.
    fit(&mut phone, f.session, None).await;
    fit(&mut phone, second, None).await;
    let sizes = eventually(|| {
        let sizes = f.desktop.sizes.lock().unwrap();
        (sizes.len() == 4).then(|| sizes[1..].to_vec())
    })
    .await;
    assert_eq!(sizes, [(f.session, None), (second, Some((20, 40))), (second, None)]);
}

#[tokio::test]
async fn a_phone_opens_a_project_only_after_unlocking() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("$ ", 0).await;
    let project = Uuid::new_v4();
    let start = serde_json::json!({"type": "start", "project": project}).to_string();
    say(&mut phone, &start).await;
    assert_eq!(next(&mut phone).await, serde_json::json!({"type": "typing", "on": false}));
    assert!(f.desktop.opened.lock().unwrap().is_empty());

    say(&mut phone, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut phone).await["on"], true);
    say(&mut phone, &start).await;
    eventually(|| (*f.desktop.opened.lock().unwrap() == [project]).then_some(())).await;
}

#[tokio::test]
async fn a_phone_splits_and_closes_only_what_it_shows_and_only_after_unlocking() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("$ ", 0).await;
    let ask = |what: &str, session: Uuid| serde_json::json!({"type": what, "session": session}).to_string();
    for what in ["split", "close"] {
        say(&mut phone, &ask(what, f.session)).await;
        assert_eq!(next(&mut phone).await, serde_json::json!({"type": "typing", "on": false}));
    }
    say(&mut phone, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut phone).await["on"], true);
    for what in ["split", "close"] {
        say(&mut phone, &ask(what, Uuid::new_v4())).await;
        say(&mut phone, &ask(what, f.session)).await;
    }
    eventually(|| (!f.desktop.closed.lock().unwrap().is_empty()).then_some(())).await;
    assert_eq!(*f.desktop.split.lock().unwrap(), [f.session]);
    assert_eq!(*f.desktop.closed.lock().unwrap(), [f.session]);
}

#[tokio::test]
async fn a_phone_closes_a_tab_only_if_it_exists_and_only_after_unlocking() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("$ ", 0).await;
    say(&mut phone, r#"{"type":"closetab","tab":"tab"}"#).await;
    assert_eq!(next(&mut phone).await, serde_json::json!({"type": "typing", "on": false}));
    assert!(f.desktop.closed_tabs.lock().unwrap().is_empty());
    say(&mut phone, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut phone).await["on"], true);
    say(&mut phone, r#"{"type":"closetab","tab":"other"}"#).await;
    say(&mut phone, r#"{"type":"closetab","tab":"tab"}"#).await;
    eventually(|| (!f.desktop.closed_tabs.lock().unwrap().is_empty()).then_some(())).await;
    assert_eq!(*f.desktop.closed_tabs.lock().unwrap(), ["tab"]);
}

#[tokio::test]
async fn asking_for_too_many_terminals_ends_the_connection() {
    let f = Fixture::new().await;
    let mut phone = f.viewing("$ ", 0).await;
    view_all(&mut phone, &vec![Uuid::new_v4(); MAX_VIEWED + 1]).await;
    assert_disconnected(&mut phone).await;
}

/// A phone with Type on, its token and a folder of the computer.
async fn with_files(f: &Fixture) -> (Phone, String, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    *f.desktop.folder.lock().unwrap() = Some(dir.path().into());
    let token = f.paired();
    let mut phone = f.connect_as(&token, ORIGIN).await.unwrap();
    assert_eq!(next(&mut phone).await["type"], "workspace");
    say(&mut phone, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut phone).await["on"], true);
    (phone, token, dir)
}

async fn ask(phone: &mut Phone, message: serde_json::Value) -> serde_json::Value {
    say(phone, &message.to_string()).await;
    next(phone).await
}

async fn ticket_for(phone: &mut Phone, message: serde_json::Value) -> String {
    let answer = ask(phone, message).await;
    answer["ticket"].as_str().unwrap_or_else(|| panic!("no ticket: {answer}")).to_string()
}

fn download_head(ticket: &str, token: &str) -> String {
    format!("GET /api/download/{ticket} HTTP/1.1\r\nHost: {AUTHORITY}\r\nCookie: {COOKIE}={token}")
}

fn upload_head(ticket: &str, token: &str) -> String {
    format!("POST /api/upload/{ticket} HTTP/1.1\r\nHost: {AUTHORITY}\r\nOrigin: {ORIGIN}\r\nCookie: {COOKIE}={token}")
}

fn count(dir: &tempfile::TempDir) -> usize {
    std::fs::read_dir(dir.path()).unwrap().count()
}

#[tokio::test]
async fn a_phone_gets_nothing_about_files_before_unlocking() {
    let f = Fixture::new().await;
    let mut phone = f.phone().await;
    assert_eq!(next(&mut phone).await["type"], "workspace");
    for message in [
        serde_json::json!({"type": "browse", "request": 1, "place": "home", "hidden": false, "auto": false}),
        serde_json::json!({"type": "download", "request": 1, "path": "/etc/hostname"}),
        serde_json::json!({"type": "upload", "request": 1, "folder": "/tmp", "name": "a", "size": 1}),
    ] {
        assert_eq!(ask(&mut phone, message).await, serde_json::json!({"type": "typing", "on": false}));
    }
}

#[tokio::test]
async fn a_phone_looks_through_folders() {
    let f = Fixture::new().await;
    let (mut phone, _, dir) = with_files(&f).await;
    std::fs::create_dir(dir.path().join("sub")).unwrap();
    std::fs::write(dir.path().join("sub/a.txt"), "123").unwrap();
    for place in [serde_json::json!("home"), serde_json::json!({"pane": f.session})] {
        let answer = ask(&mut phone, serde_json::json!({"type": "browse", "request": 7, "place": place, "hidden": false, "auto": false})).await;
        assert_eq!((&answer["type"], &answer["request"]), (&"folder".into(), &7.into()));
        assert_eq!(answer["path"], dir.path().to_str().unwrap());
        assert_eq!((&answer["entries"][0]["name"], &answer["entries"][0]["folder"]), (&"sub".into(), &true.into()));
    }
    let sub = dir.path().join("sub");
    let answer = ask(&mut phone, serde_json::json!({"type": "browse", "request": 8, "place": {"folder": sub}, "hidden": false, "auto": false})).await;
    assert_eq!((&answer["entries"][0]["name"], &answer["entries"][0]["size"]), (&"a.txt".into(), &3.into()));
    for place in [serde_json::json!({"folder": "/does/not/exist"}), serde_json::json!({"pane": Uuid::new_v4()})] {
        let answer = ask(&mut phone, serde_json::json!({"type": "browse", "request": 9, "place": place, "hidden": false, "auto": false})).await;
        assert_eq!(answer, serde_json::json!({"type": "failed", "request": 9, "reason": "missing"}));
    }
}

#[tokio::test]
async fn a_file_is_downloaded_only_by_the_phone_that_asked() {
    let f = Fixture::new().await;
    let (mut phone, token, dir) = with_files(&f).await;
    let path = dir.path().join("a page.html");
    std::fs::write(&path, "x".repeat(300_000)).unwrap();
    let ticket = ticket_for(&mut phone, serde_json::json!({"type": "download", "request": 1, "path": path})).await;
    let answer = f.request(&download_head(&ticket, &token), "").await;
    let (head, body) = answer.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("HTTP/1.1 200"));
    assert!(head.contains("content-disposition: attachment; filename*=UTF-8''a%20page.html"), "{head}");
    assert!(head.contains("content-type: application/octet-stream") && head.contains("default-src 'none'"), "{head}");
    assert_eq!(body, "x".repeat(300_000));

    assert!(f.request(&download_head(&ticket, "wrong"), "").await.starts_with("HTTP/1.1 401"));
    assert!(f.request(&download_head(&ticket, &f.paired()), "").await.starts_with("HTTP/1.1 410"));
    assert!(f.request(&upload_head(&ticket, &token), "a").await.starts_with("HTTP/1.1 410"), "not for the other direction");
    let answer = ask(&mut phone, serde_json::json!({"type": "download", "request": 2, "path": dir.path()})).await;
    assert_eq!(answer["type"], "failed", "a folder is not a file");
}

#[tokio::test]
async fn locking_takes_tickets_back() {
    let f = Fixture::new().await;
    let (mut phone, token, dir) = with_files(&f).await;
    let ticket = ticket_for(&mut phone, serde_json::json!({"type": "upload", "request": 1, "folder": dir.path(), "name": "a", "size": 1})).await;
    ask(&mut phone, serde_json::json!({"type": "lock"})).await;
    assert!(f.request(&upload_head(&ticket, &token), "a").await.starts_with("HTTP/1.1 410"));
    assert_eq!(count(&dir), 0);

    // So does hanging up.
    say(&mut phone, r#"{"type":"unlock"}"#).await;
    assert_eq!(next(&mut phone).await["on"], true);
    let ticket = ticket_for(&mut phone, serde_json::json!({"type": "upload", "request": 2, "folder": dir.path(), "name": "a", "size": 1})).await;
    drop(phone);
    eventually(|| f.shared.connected.lock().unwrap().is_empty().then_some(())).await;
    assert!(f.request(&upload_head(&ticket, &token), "a").await.starts_with("HTTP/1.1 410"));
}

#[tokio::test]
async fn what_the_page_asks_by_itself_does_not_keep_typing_unlocked() {
    let f = Fixture::new().await;
    let (mut phone, _, dir) = with_files(&f).await;
    let begun = Instant::now();
    loop {
        let browse = serde_json::json!({"type": "browse", "request": 1, "place": "home", "hidden": false, "auto": true});
        let upload = serde_json::json!({"type": "upload", "request": 1, "folder": dir.path(), "name": "a", "size": 1});
        if [ask(&mut phone, browse).await, ask(&mut phone, upload).await].iter().any(|answer| answer["type"] == "typing") {
            break;
        }
        assert!(begun.elapsed() < 5 * TYPING_LIMIT, "still unlocked");
        tokio::time::sleep(TYPING_LIMIT / 10).await;
    }
    assert!(begun.elapsed() >= TYPING_LIMIT / 2);
}

#[tokio::test]
async fn an_uploaded_file_arrives_whole_and_replaces_nothing() {
    let f = Fixture::new().await;
    let (mut phone, token, dir) = with_files(&f).await;
    std::fs::write(dir.path().join("a.txt"), "old").unwrap();
    let message = serde_json::json!({"type": "upload", "request": 1, "folder": dir.path(), "name": "a.txt", "size": 1});
    let ticket = ticket_for(&mut phone, message.clone()).await;
    let foreign = upload_head(&ticket, &token).replace(ORIGIN, "https://evil.example");
    assert!(f.request(&foreign, "x").await.starts_with("HTTP/1.1 403"));
    // More than a message of the WebSocket may have.
    let body = "y".repeat(3 * MAX_MESSAGE_BYTES);
    let answer = f.request(&upload_head(&ticket, &token), &body).await;
    assert!(answer.starts_with("HTTP/1.1 200") && answer.ends_with(r#"{"name":"a (1).txt"}"#), "{answer}");
    assert_eq!(std::fs::read_to_string(dir.path().join("a (1).txt")).unwrap(), body);
    assert_eq!(std::fs::read_to_string(dir.path().join("a.txt")).unwrap(), "old");
    assert!(f.request(&upload_head(&ticket, &token), "again").await.starts_with("HTTP/1.1 410"));
    let answer = ask(&mut phone, serde_json::json!({"type": "upload", "request": 2, "folder": dir.path(), "name": "../a", "size": 1})).await;
    assert_eq!(answer["type"], "failed");
    let message = serde_json::json!({"type": "upload", "request": 3, "folder": dir.path(), "name": "a", "size": u64::MAX});
    assert_eq!(ask(&mut phone, message).await["reason"], "full");
}

/// Sends the head of an upload and the first of its 1000 bytes.
async fn begun_upload(f: &Fixture, phone: &mut Phone, token: &str, dir: &tempfile::TempDir) -> TcpStream {
    let ticket = ticket_for(phone, serde_json::json!({"type": "upload", "request": 1, "folder": dir.path(), "name": "a", "size": 1})).await;
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).await.unwrap();
    let head = format!("{}\r\nContent-Length: 1000\r\n\r\nx", upload_head(&ticket, token));
    stream.write_all(head.as_bytes()).await.unwrap();
    eventually(|| (count(dir) == 1).then_some(())).await;
    stream
}

#[tokio::test]
async fn an_upload_that_does_not_end_leaves_nothing() {
    let f = Fixture::new().await;
    let (mut phone, token, dir) = with_files(&f).await;
    // Hung up, gone silent, and the phone removed on the computer.
    drop(begun_upload(&f, &mut phone, &token, &dir).await);
    eventually(|| (count(&dir) == 0).then_some(())).await;
    let mut silent = begun_upload(&f, &mut phone, &token, &dir).await;
    let mut answer = [0; 12];
    silent.read_exact(&mut answer).await.unwrap();
    assert_eq!(&answer, b"HTTP/1.1 408");
    assert_eq!(count(&dir), 0);
    let mut removed = begun_upload(&f, &mut phone, &token, &dir).await;
    let id = f.shared.devices.lock().unwrap().list()[0].id;
    f.shared.removed.send(id).unwrap();
    removed.read_exact(&mut answer).await.unwrap();
    assert_eq!(&answer, b"HTTP/1.1 403");
    assert_eq!(count(&dir), 0);
}

#[tokio::test]
async fn switching_off_ends_a_download() {
    let mut f = Fixture::new().await;
    let (mut phone, token, dir) = with_files(&f).await;
    let path = dir.path().join("big");
    // Without content on the disk, and more than any buffer on the way holds.
    std::fs::File::create(&path).unwrap().set_len(1 << 30).unwrap();
    let ticket = ticket_for(&mut phone, serde_json::json!({"type": "download", "request": 1, "path": path})).await;
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).await.unwrap();
    stream.write_all(format!("{}\r\n\r\n", download_head(&ticket, &token)).as_bytes()).await.unwrap();
    stream.read_exact(&mut [0; 100_000]).await.unwrap();
    f.stop.take();
    let mut rest = 0;
    let mut buffer = vec![0; 1 << 20];
    while let Ok(n @ 1..) = stream.read(&mut buffer).await {
        rest += n;
    }
    assert!(rest < 1 << 29, "{rest}");
}
