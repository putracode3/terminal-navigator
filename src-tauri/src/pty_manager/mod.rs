//! Spawns and tracks one PTY session per pane (FR-08, ADR-0003, ADR-0007).
//! Sole owner of `PtySession` (architecture.md §5.3) — runtime-only, never
//! persisted. Closing a pane tears down exactly its own session; sessions
//! are fully independent of one another.
//!
//! The output callback (`on_output`) is a plain closure rather than a Tauri
//! `AppHandle` directly — that keeps this module testable without a running
//! Tauri app, and matches the pattern used in `command_runner`.

mod command_watch;

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use thiserror::Error;
use uuid::Uuid;

pub use command_watch::FinishedCommand;
use command_watch::CommandWatch;

use crate::command_runner::{self, CommandRunnerError};
use crate::project_store::Project;

#[derive(Debug, Error)]
pub enum PtyError {
    #[error("failed to open a pseudo-terminal")]
    OpenFailed,
    #[error("failed to spawn the shell")]
    SpawnFailed,
    #[error("terminal session not found")]
    SessionNotFound,
    #[error("failed to write to the terminal")]
    WriteFailed,
    #[error("failed to resize the terminal")]
    ResizeFailed,
}

impl From<CommandRunnerError> for PtyError {
    fn from(_: CommandRunnerError) -> Self {
        PtyError::WriteFailed
    }
}

/// How much output a session may hold back while it waits for the frontend to
/// attach. Real early output is a prompt or a few lines; 1 MiB is far beyond
/// that and still cheap. Past the cap the *oldest* whole chunks are dropped,
/// so the screen the user ends up with is the most recent one. Dropping whole
/// chunks can cut an escape sequence in half, which only matters once someone
/// floods 1 MiB before the pane has even mounted. A chunk is one output batch
/// (`MAX_OUTPUT_BATCH_BYTES` plus at most one read), far below the cap.
const MAX_HELD_OUTPUT_BYTES: usize = 1024 * 1024;

/// If the frontend never attaches (its listener registration failed, or the
/// pane was torn down mid-mount), the gate opens by itself once this much time
/// has passed since the session was created — the next chunk of output or the
/// exit notification releases it. A session can therefore never stay muted.
const ATTACH_TIMEOUT: Duration = Duration::from_secs(10);

/// Shortest gap between two output events of one session, unless a batch is
/// already full. Half a 60 Hz frame: batching stays invisible, and output that
/// follows a quiet moment (a typed character's echo) is not delayed at all.
const OUTPUT_BATCH_INTERVAL: Duration = Duration::from_millis(8);

/// A batch this large is sent without waiting out the interval.
const MAX_OUTPUT_BATCH_BYTES: usize = 64 * 1024;

/// Decoded reads that may wait for the batching thread. When it is full the
/// reader stops reading, and the kernel in turn pauses the program.
const MAX_QUEUED_READS: usize = 1024;

/// Attach requests that arrive before their session exists are remembered so
/// `spawn` can honour them; bounded so a misbehaving caller can't grow it.
const MAX_PENDING_ATTACHES: usize = 256;

/// Holds a session's output — and its exit notification — until the frontend
/// has registered its listeners, then passes everything through in order.
///
/// Why: Tauri events emitted before a listener exists are not queued, and the
/// frontend registers its `listen()` calls asynchronously after the pane
/// mounts, so anything a program printed in its first moments was lost
/// (reproduced 3/3, docs/qa/test-plan.md).
///
/// One mutex guards the sink, the `attached` flag and the buffer together and
/// is held while flushing. That is the whole ordering argument: a chunk
/// arriving while `attach` flushes waits for the lock and is emitted *after*
/// the held chunks, and a chunk can be either held or emitted, never both.
/// The sink (a Tauri `emit`) is quick and non-blocking, so holding the lock
/// across it is fine.
///
/// **Constraints on the callbacks** (`on_output`/`on_exit`), because they run
/// under the gate lock: they must be quick, must never call back into
/// `PtyManager` (a `close` would take `sessions` while `attach` holds it and
/// wait on this lock), and must not wait on the main thread. Today they only
/// `emit` a Tauri event, which does not wait — but only while Tauri's
/// `tracing` feature stays off (with it, an off-main-thread `emit` waits for
/// a reply from the main thread). That is why the `attach_terminal` command
/// is `async`: it never runs on the main thread, so it can never be the
/// thing an emitting reader thread is waiting for.
struct OutputGate {
    inner: Mutex<GateInner>,
}

/// What a second receiver of a session's output gets (FR-24, ADR-0019).
#[derive(Debug, Clone, PartialEq)]
pub enum ViewerEvent {
    /// `seq` counts the batches passed on since the session started, from 1.
    /// The desktop counts the same batches as they arrive, so a snapshot of
    /// its screen "after batch n" continues exactly with batch n + 1.
    Output { seq: u64, text: String },
    Resized { rows: u16, cols: u16 },
}

/// Runs under the gate lock, with the same constraints as `on_output`.
/// Returning `false` ends the subscription.
pub type Viewer = Box<dyn FnMut(ViewerEvent) -> bool + Send>;

struct GateInner {
    sink: Box<dyn FnMut(&str) + Send>,
    on_exit: Option<Box<dyn FnOnce() + Send>>,
    /// The shell's end of the pty closed before the gate opened; `on_exit`
    /// runs when it opens, after the held output.
    exited: bool,
    attached: bool,
    held: VecDeque<String>,
    held_bytes: usize,
    created: Instant,
    max_held_bytes: usize,
    attach_timeout: Duration,
    /// Batches passed to the sink so far.
    emitted: u64,
    viewers: Vec<Viewer>,
}

impl OutputGate {
    /// The gate's lock, tolerant of poisoning: if a sink ever panicked, the
    /// state it guards (a flag and a queue of strings) is still consistent,
    /// and taking the lock must not turn one panic into a chain of them on
    /// the reader thread and in the `attach_terminal` command.
    fn lock(&self) -> MutexGuard<'_, GateInner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn new(
        sink: Box<dyn FnMut(&str) + Send>,
        on_exit: Box<dyn FnOnce() + Send>,
        max_held_bytes: usize,
        attach_timeout: Duration,
    ) -> Self {
        Self {
            inner: Mutex::new(GateInner {
                sink,
                on_exit: Some(on_exit),
                exited: false,
                attached: false,
                held: VecDeque::new(),
                held_bytes: 0,
                created: Instant::now(),
                max_held_bytes,
                attach_timeout,
                emitted: 0,
                viewers: Vec::new(),
            }),
        }
    }

    /// Called from the session's batching thread for each batch of output.
    fn push(&self, chunk: &str) {
        let mut g = self.lock();
        g.release_if_timed_out();
        if g.attached {
            g.emit(chunk);
            return;
        }
        g.held_bytes += chunk.len();
        g.held.push_back(chunk.to_string());
        while g.held_bytes > g.max_held_bytes {
            match g.held.pop_front() {
                Some(dropped) => g.held_bytes -= dropped.len(),
                None => break,
            }
        }
    }

    /// Called from the batching thread once, after the last output, when the
    /// pty's shell end has closed.
    fn finish(&self) {
        let mut g = self.lock();
        g.release_if_timed_out();
        g.exited = true;
        g.viewers.clear();
        if g.attached {
            g.run_exit();
        }
    }

    /// The frontend's listeners are registered: flush what was held, in order,
    /// then any pending exit, then stream live. Idempotent.
    fn attach(&self) {
        self.lock().open();
    }

    /// Adds a viewer for everything emitted from now on. `false` once the
    /// shell has ended. The desktop alone decides when the gate opens.
    fn watch(&self, viewer: Viewer) -> bool {
        let mut g = self.lock();
        if g.exited {
            return false;
        }
        g.viewers.push(viewer);
        true
    }

    fn resized(&self, rows: u16, cols: u16) {
        self.lock().viewers.retain_mut(|viewer| viewer(ViewerEvent::Resized { rows, cols }));
    }
}

impl GateInner {
    fn emit(&mut self, chunk: &str) {
        (self.sink)(chunk);
        self.emitted += 1;
        let seq = self.emitted;
        self.viewers.retain_mut(|viewer| viewer(ViewerEvent::Output { seq, text: chunk.to_string() }));
    }

    fn open(&mut self) {
        if self.attached {
            return;
        }
        while let Some(chunk) = self.held.pop_front() {
            self.emit(&chunk);
        }
        self.held_bytes = 0;
        self.attached = true;
        if self.exited {
            self.run_exit();
        }
    }

    fn release_if_timed_out(&mut self) {
        if !self.attached && self.created.elapsed() >= self.attach_timeout {
            self.open();
        }
    }

    fn run_exit(&mut self) {
        if let Some(on_exit) = self.on_exit.take() {
            on_exit();
        }
    }
}

/// Decodes the pty's byte stream into text across reads. A read can end in
/// the middle of a multi-byte UTF-8 character; decoding each read on its own
/// turned both halves into U+FFFD. The incomplete tail (at most 3 bytes) is
/// held back and completed by the next read instead. Bytes that are invalid
/// whatever follows are still replaced with U+FFFD, as before.
#[derive(Default)]
struct Utf8StreamDecoder {
    /// Start of a character the previous read cut off.
    tail: Vec<u8>,
}

impl Utf8StreamDecoder {
    fn decode(&mut self, bytes: &[u8]) -> String {
        if self.tail.is_empty() {
            let (text, tail) = decode_until_incomplete_tail(bytes);
            self.tail.extend_from_slice(tail);
            return text;
        }
        let mut joined = std::mem::take(&mut self.tail);
        joined.extend_from_slice(bytes);
        let (text, tail) = decode_until_incomplete_tail(&joined);
        self.tail.extend_from_slice(tail);
        text
    }

    /// The stream has ended: a character still incomplete never will be.
    fn finish(&mut self) -> String {
        if self.tail.is_empty() {
            return String::new();
        }
        self.tail.clear();
        '\u{FFFD}'.to_string()
    }
}

/// Lossily decodes `bytes`, except for an incomplete character at the very
/// end, which is returned undecoded.
fn decode_until_incomplete_tail(mut bytes: &[u8]) -> (String, &[u8]) {
    let mut text = String::with_capacity(bytes.len());
    loop {
        match std::str::from_utf8(bytes) {
            Ok(valid) => {
                text.push_str(valid);
                return (text, &[]);
            }
            Err(e) => {
                let (valid, after) = bytes.split_at(e.valid_up_to());
                // `valid_up_to` marks a prefix that is valid UTF-8.
                text.push_str(std::str::from_utf8(valid).unwrap_or_default());
                match e.error_len() {
                    Some(len) => {
                        text.push('\u{FFFD}');
                        bytes = &after[len..];
                    }
                    None => return (text, after),
                }
            }
        }
    }
}

struct Session {
    /// Input for the session's own writer thread (see `spawn_input_writer`).
    /// Dropping it, with the session, ends that thread.
    input: mpsc::Sender<Vec<u8>>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    gate: Arc<OutputGate>,
    watch: CommandWatch,
}

/// Joins the reader's chunks into batches and passes them on in order until the
/// reader is done and nothing is left.
///
/// The pty hands over output in tiny pieces (~85 bytes per read for a program
/// printing lines), and each one used to become its own event to the webview.
/// The first chunk after a quiet moment goes out immediately; only what follows
/// within `OUTPUT_BATCH_INTERVAL` is gathered.
fn forward_in_batches(rx: &mpsc::Receiver<String>, mut emit: impl FnMut(&str)) {
    let mut last_emit: Option<Instant> = None;
    while let Ok(mut batch) = rx.recv() {
        let due = last_emit.map(|t| t + OUTPUT_BATCH_INTERVAL);
        while batch.len() < MAX_OUTPUT_BATCH_BYTES {
            let wait = due.map_or(Duration::ZERO, |d| d.saturating_duration_since(Instant::now()));
            // A zero wait still takes whatever is already queued.
            match rx.recv_timeout(wait) {
                Ok(more) => batch.push_str(&more),
                Err(_) => break,
            }
        }
        emit(&batch);
        last_emit = Some(Instant::now());
    }
}

/// Starts the thread that performs a session's pty writes, in the order they
/// were queued. A pty write blocks once the program stops reading and the
/// kernel's few KB of buffer are full, so it must never happen on the caller's
/// thread (the main thread, for `write_terminal`) or under the `sessions` lock.
///
/// The thread ends when the session is dropped or a write fails (the shell's
/// end of the pty is gone, which also wakes a write that was blocked). It owns
/// the writer because dropping that writes to the pty too.
fn spawn_input_writer(mut writer: Box<dyn Write + Send>) -> mpsc::Sender<Vec<u8>> {
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        for data in rx {
            if writer.write_all(&data).and_then(|()| writer.flush()).is_err() {
                break;
            }
        }
    });
    tx
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Mutex<HashMap<Uuid, Session>>,
    /// `attach` calls that beat their `spawn`. Lock order everywhere:
    /// `sessions` first, then this — so `spawn`'s insert and `attach`'s
    /// lookup are atomic with respect to each other and no request is lost.
    pending_attaches: Mutex<HashSet<Uuid>>,
}

impl PtyManager {
    pub fn new() -> Self {
        Self { sessions: Mutex::new(HashMap::new()), pending_attaches: Mutex::new(HashSet::new()) }
    }

    /// Spawns a plain shell at `cwd` under `session_id`. `on_output` is called
    /// from a background thread every time the shell produces output — it
    /// must be cheap and non-blocking (e.g. forward to a channel or emit a
    /// Tauri event), never block waiting on the caller. `on_exit` is called
    /// exactly once, from that same background thread, when the shell's end
    /// of the pty closes (the user typed `exit`, the shell crashed, etc.) —
    /// this manager does not remove the session from `sessions` or kill the
    /// (already-dead) child itself; the caller is expected to react by
    /// calling `close` (mirroring a user-initiated close), same as it would
    /// for a manual "Close pane" — see architecture.md's PTY exit note.
    ///
    /// Both callbacks run under the session's output-gate lock, so they must
    /// stay quick and must not call back into this manager (see
    /// `OutputGate`).
    ///
    /// **Neither callback runs until `attach(session_id)`** (ADR-0007
    /// addendum): output produced in the meantime is held, in order, and
    /// delivered at that point, followed by `on_exit` if the shell already
    /// ended. See `OutputGate`.
    pub fn spawn(
        &self,
        session_id: Uuid,
        cwd: &Path,
        on_output: impl FnMut(&str) + Send + 'static,
        on_exit: impl FnOnce() + Send + 'static,
    ) -> Result<(), PtyError> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .map_err(|_| PtyError::OpenFailed)?;

        let mut cmd = CommandBuilder::new(default_shell());
        cmd.cwd(cwd);
        // Root cause of the "garbled input after Backspace" report: this
        // process's own environment doesn't always carry TERM (e.g. when
        // launched from a desktop/.desktop-file launcher rather than a
        // terminal — there's no parent terminal to have ever set it), and
        // without it the spawned shell's line editor (zsh's ZLE, driving
        // autosuggestions/syntax-highlighting) falls back to a limited/
        // wrong terminfo capability profile and emits cursor-movement
        // sequences that don't match what xterm.js (an xterm-256color-
        // compatible terminal) expects. Set it explicitly so the child
        // shell's terminal capability detection is correct regardless of
        // how this app itself was launched.
        cmd.env("TERM", "xterm-256color");
        // ADR-0017: the app's own WebKit workaround must not leak into the
        // user's shells (and from there into WebKit apps they start).
        crate::webkit_env::strip_from(&mut cmd);

        let child = pair.slave.spawn_command(cmd).map_err(|_| PtyError::SpawnFailed)?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().map_err(|_| PtyError::OpenFailed)?;
        let writer = pair.master.take_writer().map_err(|_| PtyError::OpenFailed)?;

        let gate = Arc::new(OutputGate::new(
            Box::new(on_output),
            Box::new(on_exit),
            MAX_HELD_OUTPUT_BYTES,
            ATTACH_TIMEOUT,
        ));

        let (chunks_tx, chunks_rx) = mpsc::sync_channel::<String>(MAX_QUEUED_READS);
        let output_gate = Arc::clone(&gate);
        thread::spawn(move || {
            forward_in_batches(&chunks_rx, |batch| output_gate.push(batch));
            output_gate.finish();
        });
        // Ending this thread drops `chunks_tx`, which is what lets the batching
        // thread deliver the remainder and then report the exit.
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut decoder = Utf8StreamDecoder::default();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        // Empty when the read held only the start of a character.
                        let text = decoder.decode(&buf[..n]);
                        if !text.is_empty() && chunks_tx.send(text).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            let rest = decoder.finish();
            if !rest.is_empty() {
                let _ = chunks_tx.send(rest);
            }
        });

        let mut sessions = self.sessions.lock().unwrap();
        // An attach that arrived before this spawn finished is honoured now,
        // under the same `sessions` lock `attach` takes to look us up.
        if self.pending_attaches.lock().unwrap().remove(&session_id) {
            gate.attach();
        }
        sessions.insert(
            session_id,
            Session {
                input: spawn_input_writer(writer),
                master: pair.master,
                child,
                gate,
                watch: CommandWatch::default(),
            },
        );
        Ok(())
    }

    /// Spawns a session at `project`'s path, then feeds its configured setup
    /// commands into it (FR-03 + FR-04).
    pub fn spawn_for_project(
        &self,
        session_id: Uuid,
        project: &Project,
        on_output: impl FnMut(&str) + Send + 'static,
        on_exit: impl FnOnce() + Send + 'static,
    ) -> Result<(), PtyError> {
        self.spawn(session_id, &project.path, on_output, on_exit)?;
        command_runner::run_setup_commands(project, |s| {
            self.write(session_id, s).map_err(|_| CommandRunnerError::WriteFailed)
        })?;
        Ok(())
    }

    /// Queues `data` as input for the session and returns at once; calls are
    /// delivered in order. `Ok` means queued, not yet read by the program.
    /// `WriteFailed` means an earlier write already found the shell gone.
    pub fn write(&self, session_id: Uuid, data: &str) -> Result<(), PtyError> {
        let sessions = self.sessions.lock().unwrap();
        let session = sessions.get(&session_id).ok_or(PtyError::SessionNotFound)?;
        session.input.send(data.as_bytes().to_vec()).map_err(|_| PtyError::WriteFailed)
    }

    pub fn resize(&self, session_id: Uuid, rows: u16, cols: u16) -> Result<(), PtyError> {
        let sessions = self.sessions.lock().unwrap();
        let session = sessions.get(&session_id).ok_or(PtyError::SessionNotFound)?;
        session
            .master
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|_| PtyError::ResizeFailed)?;
        session.gate.resized(rows, cols);
        Ok(())
    }

    /// Adds a second receiver of the session's output (FR-24, ADR-0019).
    /// `false` if there is no such session or its shell has ended.
    pub fn watch(&self, session_id: Uuid, viewer: Viewer) -> bool {
        let sessions = self.sessions.lock().unwrap();
        sessions.get(&session_id).is_some_and(|session| session.gate.watch(viewer))
    }

    /// The frontend has registered its output and exit listeners for
    /// `session_id`: release whatever was held, then stream live. Idempotent.
    ///
    /// Infallible on purpose. The frontend fires `open_terminal` and, from
    /// the mounted pane, `attach_terminal` concurrently, so this can arrive
    /// before the session exists; rejecting it would leave the pane muted
    /// forever. It is remembered instead (bounded) and `spawn` applies it.
    pub fn attach(&self, session_id: Uuid) {
        let sessions = self.sessions.lock().unwrap();
        match sessions.get(&session_id) {
            Some(session) => session.gate.attach(),
            None => {
                let mut pending = self.pending_attaches.lock().unwrap();
                if pending.len() >= MAX_PENDING_ATTACHES {
                    pending.clear();
                }
                pending.insert(session_id);
            }
        }
    }

    /// The shell's *current* working directory (FR-19, ADR-0015), read from
    /// the OS rather than tracked: a `cd` raises no event this app could hear,
    /// and OSC 7 would need per-shell configuration. `None` when it can't be
    /// determined — no such session, the shell has exited, or a non-Linux
    /// build — and the caller then falls back to the pane's spawn cwd.
    /// Read-only: never persists or mutates anything.
    pub fn live_cwd(&self, session_id: Uuid) -> Option<PathBuf> {
        let pid = self.sessions.lock().unwrap().get(&session_id)?.child.process_id()?;
        read_process_cwd(pid)
    }

    /// Samples every session once (FR-22) and returns the foreground commands
    /// that have finished since the last call after running for at least `min`.
    /// Meant to be called about once a second; costs a few syscalls per pane.
    pub fn finished_commands(&self, now: Instant, min: Duration) -> Vec<(Uuid, FinishedCommand)> {
        let mut sessions = self.sessions.lock().unwrap();
        sessions
            .iter_mut()
            .filter_map(|(id, session)| {
                let shell = session.child.process_id()? as i32;
                let foreground = foreground_group(session.master.as_ref())?;
                let finished = session.watch.observe(
                    foreground,
                    shell,
                    now,
                    min,
                    command_watch::process_name,
                    command_watch::is_stopped,
                )?;
                Some((*id, finished))
            })
            .collect()
    }

    /// FR-27: names of the programs that closing these sessions (all of them
    /// for `None`) would stop, one per session. A shell at its prompt is none.
    pub fn running_commands(&self, only: Option<&[Uuid]>) -> Vec<String> {
        let sessions = self.sessions.lock().unwrap();
        sessions
            .iter()
            .filter(|(id, _)| only.is_none_or(|only| only.contains(id)))
            .filter_map(|(_, session)| {
                let shell = session.child.process_id()? as i32;
                match foreground_group(session.master.as_ref()) {
                    // Without /proc the name is unknown, but it does run.
                    Some(group) if group != shell => command_watch::process_name(group)
                        .or_else(|| (!cfg!(target_os = "linux")).then(|| "A program".to_string())),
                    _ => command_watch::stopped_job(shell),
                }
            })
            .collect()
    }

    /// Tears down exactly this session — never affects any other pane's session.
    /// May take a moment: `kill` gives the shell a grace period (~200 ms) to
    /// exit. That wait happens after `sessions` is released, so it never holds
    /// up another pane.
    pub fn close(&self, session_id: Uuid) -> Result<(), PtyError> {
        let mut session = {
            let mut sessions = self.sessions.lock().unwrap();
            self.pending_attaches.lock().unwrap().remove(&session_id);
            sessions.remove(&session_id).ok_or(PtyError::SessionNotFound)?
        };
        let _ = session.child.kill();
        Ok(())
    }
}

#[cfg(unix)]
fn foreground_group(master: &dyn MasterPty) -> Option<i32> {
    master.process_group_leader()
}

#[cfg(not(unix))]
fn foreground_group(_master: &dyn MasterPty) -> Option<i32> {
    None
}

/// `/proc/<pid>/cwd` on Linux; `None` elsewhere (ADR-0015, risk §9.8).
#[cfg(target_os = "linux")]
fn read_process_cwd(pid: u32) -> Option<PathBuf> {
    let target = std::fs::read_link(format!("/proc/{pid}/cwd")).ok()?;
    // The kernel appends " (deleted)" to the link target of a removed
    // directory; that string is not a usable path, so report "unknown" and
    // let the caller fall back.
    if target.to_string_lossy().ends_with(" (deleted)") {
        return None;
    }
    Some(target)
}

#[cfg(not(target_os = "linux"))]
fn read_process_cwd(_pid: u32) -> Option<PathBuf> {
    None
}

fn default_shell() -> String {
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;
    use tempfile::tempdir;

    /// Reads accumulated PTY output off `rx` until `needle` appears or the
    /// timeout elapses — PTY output arrives in arbitrary-sized chunks on a
    /// background thread, so tests must accumulate rather than expect one shot.
    fn wait_for_output(rx: &mpsc::Receiver<String>, needle: &str, timeout: Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        let mut acc = String::new();
        while std::time::Instant::now() < deadline {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                acc.push_str(&chunk);
                if acc.contains(needle) {
                    return true;
                }
            }
        }
        false
    }

    #[test]
    fn live_cwd_is_none_for_an_unknown_session() {
        assert_eq!(PtyManager::new().live_cwd(Uuid::new_v4()), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn read_process_cwd_reads_a_real_process_directory() {
        let here = std::env::current_dir().unwrap().canonicalize().unwrap();
        assert_eq!(read_process_cwd(std::process::id()), Some(here));
        assert_eq!(read_process_cwd(u32::MAX), None, "a pid that does not exist is 'unknown', not an error");
    }

    /// FR-19's point: the directory is where the shell *is now*, not where it
    /// was spawned — a `cd` raises no event, so this is only knowable by
    /// asking the OS.
    #[cfg(target_os = "linux")]
    #[test]
    fn live_cwd_follows_a_cd_inside_the_shell() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let sub = dir.path().join("sub");
        std::fs::create_dir(&sub).unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();
        manager
            .spawn(session_id, dir.path(), move |c| { let _ = tx.send(c.to_string()); }, || {})
            .unwrap();
        manager.attach(session_id);

        assert_eq!(manager.live_cwd(session_id), Some(dir.path().canonicalize().unwrap()));

        manager.write(session_id, "cd sub && echo CD-DONE-$((6*7))\n").unwrap();
        assert!(wait_for_output(&rx, "CD-DONE-42", Duration::from_secs(5)));
        assert_eq!(manager.live_cwd(session_id), Some(sub.canonicalize().unwrap()));

        manager.close(session_id).unwrap();
    }

    /// Runs `f` on its own thread and reports whether it finished in time, so
    /// a call that blocks forever fails the test instead of hanging the suite.
    fn finishes_within(timeout: Duration, f: impl FnOnce() + Send + 'static) -> bool {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            f();
            let _ = tx.send(());
        });
        rx.recv_timeout(timeout).is_ok()
    }

    /// Spawns a shell and has it run `program` with the terminal in raw mode,
    /// returning once that program is running (raw: input is not line-buffered
    /// or dropped by the kernel, exactly what a full-screen program sets).
    fn spawn_running(manager: &PtyManager, dir: &Path, program: &str) -> Uuid {
        let id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();
        manager.spawn(id, dir, move |c| { let _ = tx.send(c.to_string()); }, || {}).unwrap();
        manager.attach(id);
        manager.write(id, &format!("stty raw -echo; echo READY-$((6*7)); {program}\n")).unwrap();
        assert!(wait_for_output(&rx, "READY-42", Duration::from_secs(5)));
        id
    }

    /// Runs `forward_in_batches` over `chunks`, all queued up front.
    fn batches_of(chunks: &[&str]) -> Vec<String> {
        let (tx, rx) = mpsc::channel();
        for c in chunks {
            tx.send(c.to_string()).unwrap();
        }
        drop(tx);
        let mut out = Vec::new();
        forward_in_batches(&rx, |b| out.push(b.to_string()));
        out
    }

    #[test]
    fn queued_output_is_joined_in_order_and_flushed_at_the_end() {
        assert_eq!(batches_of(&["a", "b", "é", "c"]), vec!["abéc"]);
        assert!(batches_of(&[]).is_empty());
    }

    #[test]
    fn a_batch_stops_growing_once_it_is_full() {
        let chunk = "x".repeat(4096);
        let batches = batches_of(&vec![chunk.as_str(); 64]);
        assert_eq!(batches.iter().map(String::len).collect::<Vec<_>>(), vec![MAX_OUTPUT_BATCH_BYTES; 4]);
    }

    /// A single chunk must not wait for company: this is a keystroke's echo.
    /// The sender stays alive and silent, so waiting for more would hang.
    #[test]
    fn output_after_a_quiet_moment_is_passed_on_without_waiting_for_more() {
        let (tx, rx) = mpsc::channel::<String>();
        let (out_tx, out_rx) = mpsc::channel::<String>();
        std::thread::spawn(move || forward_in_batches(&rx, |b| out_tx.send(b.to_string()).unwrap()));
        for key in ["a", "b"] {
            tx.send(key.to_string()).unwrap();
            assert_eq!(out_rx.recv_timeout(Duration::from_secs(2)).unwrap(), key);
            std::thread::sleep(OUTPUT_BATCH_INTERVAL * 2);
        }
    }

    /// The point of batching, with a real pty: the number of events follows
    /// elapsed time and volume, not how finely the program's writes were cut.
    #[test]
    fn a_flood_of_lines_arrives_complete_in_few_events() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();
        let started = Instant::now();
        manager.spawn(id, dir.path(), move |c| { let _ = tx.send(c.to_string()); }, || {}).unwrap();
        manager.attach(id);
        manager.write(id, "stty -echo; echo BEGIN-$((6*7)); seq 1 100000; echo END-$((6*7))\n").unwrap();

        let (mut all, mut events) = (String::new(), 0u128);
        let deadline = Instant::now() + Duration::from_secs(20);
        while !all.contains("END-42") && Instant::now() < deadline {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                all.push_str(&chunk);
                events += 1;
            }
        }
        let allowed = started.elapsed().as_millis() / OUTPUT_BATCH_INTERVAL.as_millis()
            + (all.len() / MAX_OUTPUT_BATCH_BYTES) as u128
            + 2;

        let body = all.split("BEGIN-42\r\n").nth(1).expect("start marker").split("END-42").next().unwrap();
        let expected: String = (1..=100_000).map(|n| format!("{n}\r\n")).collect();
        assert!(body == expected, "output was lost, damaged or reordered");
        assert!(events <= allowed, "{events} events, expected at most {allowed}");
        manager.close(id).unwrap();
    }

    /// Regression: `write` used to run a blocking pty write while holding the
    /// lock every session shares, on the main thread. The kernel buffers only
    /// some KB of unread input, so one large paste into a program that wasn't
    /// reading froze every pane, and `close` could not get the lock to end it.
    #[test]
    fn a_program_that_does_not_read_its_input_blocks_no_one() {
        let manager = Arc::new(PtyManager::new());
        let dir = tempdir().unwrap();
        let stuck = spawn_running(&manager, dir.path(), "sleep 30");
        let other = spawn_running(&manager, dir.path(), "cat > other.txt");

        let m = Arc::clone(&manager);
        assert!(
            finishes_within(Duration::from_secs(2), move || m.write(stuck, &"x".repeat(256 * 1024)).unwrap()),
            "writing to a program that isn't reading must not block the caller"
        );
        let m = Arc::clone(&manager);
        assert!(
            finishes_within(Duration::from_secs(2), move || {
                m.write(other, "hello").unwrap();
                m.resize(other, 30, 100).unwrap();
            }),
            "other panes must stay usable"
        );
        let m = Arc::clone(&manager);
        assert!(
            finishes_within(Duration::from_secs(2), move || m.close(stuck).unwrap()),
            "the stuck pane must still be closable"
        );
        manager.close(other).unwrap();
    }

    /// The other half: input that had to wait is delivered complete and in
    /// order once the program starts reading.
    #[test]
    fn input_queued_while_the_program_was_busy_arrives_intact_and_in_order() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let expected: String = (0..20_000).map(|i| format!("{i:05};")).collect();
        let id = spawn_running(
            &manager,
            dir.path(),
            &format!("sleep 1; head -c {} > got.txt; mv got.txt done.txt", expected.len()),
        );

        let (big, rest) = expected.split_at(100_000);
        manager.write(id, big).unwrap();
        for piece in rest.as_bytes().chunks(7) {
            manager.write(id, std::str::from_utf8(piece).unwrap()).unwrap();
        }

        let done = dir.path().join("done.txt");
        let deadline = Instant::now() + Duration::from_secs(10);
        while !done.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(std::fs::read_to_string(&done).expect("all input must arrive") == expected, "input was reordered or damaged");
        manager.close(id).unwrap();
    }

    #[test]
    fn spawned_shell_always_sees_term_xterm_256color_regardless_of_this_processs_own_env() {
        // Regression test: this app is not always launched from a terminal
        // (e.g. a desktop launcher's .desktop file has no parent terminal at
        // all, so nothing has ever set TERM) — the spawned shell must not
        // silently inherit whatever (possibly absent/wrong) TERM this
        // process happens to have, or its line editor falls back to a
        // wrong/limited terminfo capability profile and misrenders cursor
        // movement (the "garbled input after Backspace" report's real
        // cause). Deliberately set this test process's own TERM to
        // something else first, proving the child gets an explicit
        // override rather than an inherited value that happens to match.
        // SAFETY: this test binary doesn't run other tests that read TERM
        // concurrently, so this process-wide mutation doesn't race. If a
        // future test also needs to read/assert on $TERM, serialize it
        // against this one (e.g. the `serial_test` crate's #[serial]) —
        // cargo test runs this file's tests in parallel by default, and
        // this mutation is process-wide, not thread-local.
        unsafe {
            std::env::set_var("TERM", "not-the-right-value");
        }

        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();

        manager
            .spawn(
                session_id,
                dir.path(),
                move |chunk| {
                    let _ = tx.send(chunk.to_string());
                },
                || {},
            )
            .unwrap();

        manager.attach(session_id);
        manager.write(session_id, "echo TERM-IS-[$TERM]\n").unwrap();

        assert!(
            wait_for_output(&rx, "TERM-IS-[xterm-256color]", Duration::from_secs(5)),
            "expected the spawned shell to see TERM=xterm-256color regardless of this process's own TERM"
        );

        manager.close(session_id).unwrap();
    }

    #[test]
    fn spawned_shell_does_not_inherit_the_apps_own_webkit_workaround() {
        // ADR-0017 (debugger session 2026-12-21): the app sets
        // WEBKIT_SKIA_ENABLE_CPU_RENDERING for its own webview; a shell in a
        // pane must not inherit it. SAFETY: no other test reads this variable.
        unsafe {
            std::env::set_var(crate::webkit_env::CPU_RENDERING_VAR, "1");
        }
        crate::webkit_env::mark_applied_for_test();

        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();

        manager
            .spawn(
                session_id,
                dir.path(),
                move |chunk| {
                    let _ = tx.send(chunk.to_string());
                },
                || {},
            )
            .unwrap();

        manager.attach(session_id);
        manager
            .write(session_id, "echo SKIA-IS-[${WEBKIT_SKIA_ENABLE_CPU_RENDERING-unset}]\n")
            .unwrap();

        assert!(
            wait_for_output(&rx, "SKIA-IS-[unset]", Duration::from_secs(5)),
            "expected the spawned shell not to see the app's WebKit workaround variable"
        );

        manager.close(session_id).unwrap();
    }

    #[test]
    fn spawned_shell_echoes_a_written_command() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();

        manager
            .spawn(
                session_id,
                dir.path(),
                move |chunk| {
                    let _ = tx.send(chunk.to_string());
                },
                || {},
            )
            .unwrap();

        manager.attach(session_id); // output only flows once the frontend has attached
        manager.write(session_id, "echo pty-manager-test-marker\n").unwrap();

        assert!(
            wait_for_output(&rx, "pty-manager-test-marker", Duration::from_secs(5)),
            "expected the echoed marker to appear in PTY output"
        );

        manager.close(session_id).unwrap();
    }

    #[test]
    fn spawn_for_project_runs_setup_commands_automatically() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();

        let now = chrono::Utc::now();
        let project = Project {
            id: Uuid::new_v4(),
            name: "test".into(),
            path: dir.path().to_path_buf(),
            setup_commands: vec!["echo auto-run-marker".into()],
            notes: String::new(),
            created_at: now,
            updated_at: now,
        };

        manager
            .spawn_for_project(
                session_id,
                &project,
                move |chunk| {
                    let _ = tx.send(chunk.to_string());
                },
                || {},
            )
            .unwrap();

        manager.attach(session_id);
        assert!(
            wait_for_output(&rx, "auto-run-marker", Duration::from_secs(5)),
            "expected the setup command's output to appear without the user typing anything"
        );

        manager.close(session_id).unwrap();
    }


    /// Everything `rx` has received so far, without waiting.
    fn drain(rx: &mpsc::Receiver<String>) -> String {
        let mut out = String::new();
        while let Ok(chunk) = rx.try_recv() {
            out.push_str(&chunk);
        }
        out
    }

    // Debugger session 2026-09-25 (docs/qa/test-plan.md §6): output a program
    // printed right after its PTY was spawned was dropped, because the
    // frontend registers its Tauri event listener asynchronously after the
    // pane mounts and events emitted earlier are not queued. Output is now
    // held per session until the frontend calls `attach`.

    #[test]
    fn output_produced_before_attach_is_held_then_delivered_in_order_exactly_once() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();
        manager
            .spawn(session_id, dir.path(), move |chunk| { let _ = tx.send(chunk.to_string()); }, || {})
            .unwrap();

        // `printf` so the marker text appears only in the program's output,
        // not also in the shell's echo of the command line.
        manager.write(session_id, "printf 'early-%s\\n' one two three\n").unwrap();
        std::thread::sleep(Duration::from_millis(800));
        assert_eq!(drain(&rx), "", "nothing may reach the sink before the frontend attaches");

        manager.attach(session_id);

        assert!(wait_for_output(&rx, "early-three", Duration::from_secs(5)), "held output must arrive once attached");
        // wait_for_output consumed what it read; the whole stream is checked below.
        manager.close(session_id).unwrap();
    }

    #[test]
    fn held_output_keeps_its_order_and_is_not_duplicated() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();
        manager
            .spawn(session_id, dir.path(), move |chunk| { let _ = tx.send(chunk.to_string()); }, || {})
            .unwrap();
        manager.write(session_id, "printf 'seq-%s\\n' one two three\n").unwrap();
        std::thread::sleep(Duration::from_millis(800));
        manager.attach(session_id);
        // Wait for the output itself, not a fixed time: on a busy machine the
        // shell may need seconds to start. Then linger to catch a duplicate.
        let mut all = String::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(15);
        while !all.contains("seq-three") && std::time::Instant::now() < deadline {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(100)) {
                all.push_str(&chunk);
            }
        }
        std::thread::sleep(Duration::from_millis(300));
        all.push_str(&drain(&rx));

        let (one, two, three) = (all.find("seq-one"), all.find("seq-two"), all.find("seq-three"));
        assert!(one.is_some() && two.is_some() && three.is_some(), "all three lines delivered: {all:?}");
        assert!(one < two && two < three, "in order: {all:?}");
        for marker in ["seq-one", "seq-two", "seq-three"] {
            assert_eq!(all.matches(marker).count(), 1, "{marker} exactly once: {all:?}");
        }
        manager.close(session_id).unwrap();
    }

    /// FR-22, against a real shell: the finished command is reported by name,
    /// and an idle prompt reports nothing.
    #[test]
    fn finished_commands_reports_a_command_run_in_a_real_shell() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        manager.spawn(session_id, dir.path(), |_| {}, || {}).unwrap();
        manager.write(session_id, "sleep 2\n").unwrap();

        let mut finished = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(20);
        while !finished.iter().any(|(_, f): &(Uuid, FinishedCommand)| f.command == "sleep") && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
            finished.extend(manager.finished_commands(Instant::now(), Duration::from_secs(1)));
        }
        let (id, command) = finished.last().expect("the command was reported");
        assert_eq!((*id, command.command.as_str()), (session_id, "sleep"));

        std::thread::sleep(Duration::from_millis(1200));
        assert!(manager.finished_commands(Instant::now(), Duration::ZERO).is_empty());
        manager.close(session_id).unwrap();
    }

    /// FR-27, against a real shell.
    #[test]
    #[cfg(target_os = "linux")]
    fn running_commands_names_foreground_and_stopped_programs_only() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let (busy, idle) = (Uuid::new_v4(), Uuid::new_v4());
        for id in [busy, idle] {
            manager.spawn(id, dir.path(), |_| {}, || {}).unwrap();
        }
        let wait_for = |expected: &[&str]| {
            let deadline = Instant::now() + Duration::from_secs(20);
            // Shell startup files run programs of their own, so it has to stay so.
            let mut since = None;
            while Instant::now() < deadline {
                if manager.running_commands(None) == expected {
                    if since.get_or_insert_with(Instant::now).elapsed() > Duration::from_millis(500) {
                        return;
                    }
                } else {
                    since = None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            panic!("expected {expected:?}, got {:?}", manager.running_commands(None));
        };
        wait_for(&[]);
        manager.write(busy, "sleep 60\n").unwrap();
        wait_for(&["sleep"]);
        assert_eq!(manager.running_commands(Some(&[busy])), ["sleep"]);
        assert!(manager.running_commands(Some(&[idle])).is_empty());

        manager.write(busy, "\x1a").unwrap(); // Ctrl+Z
        wait_for(&["sleep"]);
        manager.write(busy, "kill -9 %1\n").unwrap();
        wait_for(&[]);
        manager.write(busy, "sleep 60 &\n").unwrap();
        wait_for(&[]);
        for id in [busy, idle] {
            manager.close(id).unwrap();
        }
    }

    #[test]
    fn output_after_attach_streams_live() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();
        manager
            .spawn(session_id, dir.path(), move |chunk| { let _ = tx.send(chunk.to_string()); }, || {})
            .unwrap();
        manager.attach(session_id);

        manager.write(session_id, "printf 'live-%s\\n' now\n").unwrap();

        assert!(wait_for_output(&rx, "live-now", Duration::from_secs(5)));
        manager.close(session_id).unwrap();
    }

    #[test]
    fn exit_before_attach_is_held_until_attach() {
        // The same defect for the exit event: a shell that dies before the
        // frontend's listener exists would leave the pane open forever.
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (exit_tx, exit_rx) = mpsc::channel::<()>();
        manager
            .spawn(session_id, dir.path(), |_| {}, move || { let _ = exit_tx.send(()); })
            .unwrap();
        manager.write(session_id, "exit\n").unwrap();

        assert!(exit_rx.recv_timeout(Duration::from_millis(1500)).is_err(), "on_exit must wait for attach");
        manager.attach(session_id);
        exit_rx.recv_timeout(Duration::from_secs(5)).expect("on_exit fires once attached");
    }

    #[test]
    fn attach_that_arrives_before_the_session_exists_is_remembered() {
        // The frontend fires `open_terminal` and, from the mounted pane,
        // `attach_terminal` concurrently: attach can win the race. It must
        // not be rejected (the pane would stay muted forever).
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        manager.attach(session_id);
        let (tx, rx) = mpsc::channel::<String>();

        manager
            .spawn(session_id, dir.path(), move |chunk| { let _ = tx.send(chunk.to_string()); }, || {})
            .unwrap();
        manager.write(session_id, "printf 'pre-%s\\n' attached\n").unwrap();

        assert!(wait_for_output(&rx, "pre-attached", Duration::from_secs(5)), "already attached: output streams at once");
        manager.close(session_id).unwrap();
    }


    // Debugger session 2026-09-29: each pty read was decoded on its own with
    // `from_utf8_lossy`, so a multi-byte character straddling two reads
    // reached the terminal as U+FFFD replacement characters.

    #[test]
    fn multi_byte_characters_split_across_reads_arrive_intact() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (tx, rx) = mpsc::channel::<String>();
        manager
            .spawn(session_id, dir.path(), move |chunk| { let _ = tx.send(chunk.to_string()); }, || {})
            .unwrap();
        manager.attach(session_id);

        // 60 KB of 2- and 3-byte characters with a 6-byte period. A full pty
        // read is 4095 bytes on Linux, which a 5-byte period divides evenly —
        // every read would end on a character boundary and hide the bug.
        // Octal escapes keep the characters out of the shell's echo of the command.
        manager
            .write(session_id, "yes \"$(printf '\\303\\251\\342\\202\\254x')\" | head -n 10000 | tr -d '\\n'; printf '\\nutf8-%s\\n' done\n")
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(10);
        let mut all = String::new();
        while Instant::now() < deadline && !all.contains("utf8-done") {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                all.push_str(&chunk);
            }
        }
        manager.close(session_id).unwrap();

        assert!(all.contains("utf8-done"), "command finished");
        assert_eq!(all.matches('\u{FFFD}').count(), 0, "no character may be torn apart");
        assert_eq!(all.matches("é€x").count(), 10000);
    }

    #[test]
    fn utf8_stream_decoder_carries_a_split_character_to_the_next_read() {
        let mut decoder = Utf8StreamDecoder::default();
        let euro = "€".as_bytes(); // e2 82 ac
        assert_eq!(decoder.decode(&[b'a', euro[0]]), "a");
        assert_eq!(decoder.decode(&euro[1..2]), "");
        assert_eq!(decoder.decode(&[euro[2], b'b']), "€b");
    }

    #[test]
    fn utf8_stream_decoder_still_replaces_genuinely_invalid_bytes() {
        let mut decoder = Utf8StreamDecoder::default();
        // A lone continuation byte and a truncated sequence cut off by
        // ASCII are invalid no matter what follows: replaced, not held.
        assert_eq!(decoder.decode(&[b'a', 0x80, b'b']), "a\u{FFFD}b");
        assert_eq!(decoder.decode(&[0xe2, 0x82, b'c']), "\u{FFFD}c");
        // A held prefix that the next read proves invalid is replaced too.
        assert_eq!(decoder.decode(&[0xe2]), "");
        assert_eq!(decoder.decode(b"d"), "\u{FFFD}d");
    }

    #[test]
    fn utf8_stream_decoder_replaces_a_character_cut_off_by_the_end_of_the_stream() {
        let mut decoder = Utf8StreamDecoder::default();
        assert_eq!(decoder.decode(&[b'a', 0xe2, 0x82]), "a");
        assert_eq!(decoder.finish(), "\u{FFFD}");
        assert_eq!(decoder.finish(), "", "nothing left after finishing");
    }

    // ---- OutputGate in isolation (no PTY, no timing luck) -----------------

    /// What a test gate's sink and exit callback recorded.
    type Recorded<T> = Arc<Mutex<Vec<T>>>;

    fn collecting_gate(max_held: usize, timeout: Duration) -> (Arc<OutputGate>, Recorded<String>, Recorded<&'static str>) {
        let out = Arc::new(Mutex::new(Vec::<String>::new()));
        let events = Arc::new(Mutex::new(Vec::<&'static str>::new()));
        let (o, e1, e2) = (Arc::clone(&out), Arc::clone(&events), Arc::clone(&events));
        let gate = Arc::new(OutputGate::new(
            Box::new(move |c| {
                o.lock().unwrap().push(c.to_string());
                e1.lock().unwrap().push("out");
            }),
            Box::new(move || e2.lock().unwrap().push("exit")),
            max_held,
            timeout,
        ));
        (gate, out, events)
    }

    #[test]
    fn gate_holds_chunks_until_attach_then_flushes_them_in_order() {
        let (gate, out, _) = collecting_gate(1024, Duration::from_secs(60));
        gate.push("a");
        gate.push("b");
        assert!(out.lock().unwrap().is_empty());

        gate.attach();
        gate.push("c");

        assert_eq!(*out.lock().unwrap(), vec!["a", "b", "c"]);
    }

    fn watcher(events: &Recorded<ViewerEvent>) -> Viewer {
        let events = Arc::clone(events);
        Box::new(move |event| {
            events.lock().unwrap().push(event);
            true
        })
    }

    fn output(seq: u64, text: &str) -> ViewerEvent {
        ViewerEvent::Output { seq, text: text.to_string() }
    }

    #[test]
    fn a_viewer_gets_output_numbered_from_the_sessions_first_batch() {
        let (gate, desktop, _) = collecting_gate(1024, Duration::from_secs(60));
        gate.push("one");
        gate.attach();
        gate.push("two");
        let seen: Recorded<ViewerEvent> = Recorded::default();
        assert!(gate.watch(watcher(&seen)));
        gate.push("three");

        assert_eq!(*seen.lock().unwrap(), vec![output(3, "three")]);
        assert_eq!(*desktop.lock().unwrap(), vec!["one", "two", "three"]);
    }

    #[test]
    fn a_viewer_is_told_about_a_new_grid_size() {
        let (gate, _, _) = collecting_gate(1024, Duration::from_secs(60));
        let seen: Recorded<ViewerEvent> = Recorded::default();
        gate.watch(watcher(&seen));
        gate.resized(30, 100);
        assert_eq!(*seen.lock().unwrap(), vec![ViewerEvent::Resized { rows: 30, cols: 100 }]);
    }

    #[test]
    fn a_viewer_that_cannot_keep_up_is_dropped_and_the_desktop_is_not() {
        let (gate, desktop, _) = collecting_gate(1024, Duration::from_secs(60));
        gate.attach();
        let calls = Arc::new(Mutex::new(0));
        let counted = Arc::clone(&calls);
        gate.watch(Box::new(move |_| {
            *counted.lock().unwrap() += 1;
            false
        }));
        gate.push("a");
        gate.push("b");
        assert_eq!(*calls.lock().unwrap(), 1);
        assert_eq!(*desktop.lock().unwrap(), vec!["a", "b"]);
    }

    #[test]
    fn viewers_are_released_when_the_shell_ends_and_none_can_join_afterwards() {
        let (gate, _, _) = collecting_gate(1024, Duration::from_secs(60));
        let alive = Arc::new(());
        let held = Arc::clone(&alive);
        gate.watch(Box::new(move |_| {
            let _ = &held;
            true
        }));
        gate.finish();
        assert_eq!(Arc::strong_count(&alive), 1);
        assert!(!gate.watch(Box::new(|_| true)));
    }

    #[test]
    fn watching_an_unknown_session_is_refused() {
        assert!(!PtyManager::new().watch(Uuid::new_v4(), Box::new(|_| true)));
    }

    #[test]
    fn gate_attach_is_idempotent_and_never_replays() {
        let (gate, out, _) = collecting_gate(1024, Duration::from_secs(60));
        gate.push("a");
        gate.attach();
        gate.attach();
        gate.push("b");
        gate.attach();
        assert_eq!(*out.lock().unwrap(), vec!["a", "b"]);
    }

    #[test]
    fn gate_delivers_a_held_exit_after_the_held_output() {
        let (gate, _, events) = collecting_gate(1024, Duration::from_secs(60));
        gate.push("last words");
        gate.finish();
        assert!(events.lock().unwrap().is_empty(), "nothing before attach");

        gate.attach();

        assert_eq!(*events.lock().unwrap(), vec!["out", "exit"]);
    }

    #[test]
    fn gate_runs_exit_at_once_when_already_attached_and_only_once() {
        let (gate, _, events) = collecting_gate(1024, Duration::from_secs(60));
        gate.attach();
        gate.finish();
        gate.finish();
        gate.attach();
        assert_eq!(*events.lock().unwrap(), vec!["exit"]);
    }

    #[test]
    fn gate_drops_the_oldest_chunks_beyond_the_cap_and_keeps_the_newest() {
        let (gate, out, _) = collecting_gate(10, Duration::from_secs(60));
        for chunk in ["aaaa", "bbbb", "cccc", "dddd"] {
            gate.push(chunk); // 16 bytes offered, cap 10
        }
        gate.attach();
        assert_eq!(*out.lock().unwrap(), vec!["cccc", "dddd"]);
    }

    #[test]
    fn gate_opens_itself_when_nobody_attaches_within_the_timeout() {
        // A pane whose listener registration failed must not stay muted.
        // Generous margins: the first assertion must hold even if this thread
        // is descheduled for a while between creating the gate and pushing.
        let (gate, out, _) = collecting_gate(1024, Duration::from_millis(1500));
        gate.push("early");
        assert!(out.lock().unwrap().is_empty());

        std::thread::sleep(Duration::from_millis(1700));
        gate.push("late");

        assert_eq!(*out.lock().unwrap(), vec!["early", "late"]);
    }

    #[test]
    fn gate_releases_a_held_exit_on_timeout_too() {
        let (gate, _, events) = collecting_gate(1024, Duration::from_millis(300));
        std::thread::sleep(Duration::from_millis(500));
        gate.finish();
        assert_eq!(*events.lock().unwrap(), vec!["exit"]);
    }

    #[test]
    fn gate_never_loses_or_duplicates_or_reorders_a_chunk_that_races_attach() {
        // Many rounds: a producer thread pushes numbered chunks as fast as it
        // can while another thread calls attach at an arbitrary moment. The
        // sink must see 0..N exactly once each, in order, whichever side of
        // the flush each chunk landed on.
        for round in 0..200 {
            let (gate, out, _) = collecting_gate(usize::MAX, Duration::from_secs(60));
            const N: usize = 300;
            let producer = {
                let gate = Arc::clone(&gate);
                std::thread::spawn(move || {
                    for i in 0..N {
                        gate.push(&i.to_string());
                    }
                })
            };
            let attacher = {
                let gate = Arc::clone(&gate);
                std::thread::spawn(move || {
                    for _ in 0..(round % 50) {
                        std::thread::yield_now();
                    }
                    gate.attach();
                })
            };
            producer.join().unwrap();
            attacher.join().unwrap();

            let got = out.lock().unwrap().clone();
            let expected: Vec<String> = (0..N).map(|i| i.to_string()).collect();
            assert_eq!(got, expected, "round {round}");
        }
    }

    #[test]
    fn a_panicking_sink_does_not_turn_every_later_call_into_a_panic() {
        let out = Arc::new(Mutex::new(Vec::<String>::new()));
        let o = Arc::clone(&out);
        let gate = Arc::new(OutputGate::new(
            Box::new(move |c| {
                if c == "boom" {
                    panic!("sink failed");
                }
                o.lock().unwrap().push(c.to_string());
            }),
            Box::new(|| {}),
            1024,
            Duration::from_secs(60),
        ));
        gate.attach();
        let poisoner = {
            let gate = Arc::clone(&gate);
            std::thread::spawn(move || gate.push("boom"))
        };
        assert!(poisoner.join().is_err(), "the sink panic propagates to its own thread");

        // The gate is poisoned now; later calls must still work.
        gate.push("after");
        gate.attach();
        assert_eq!(*out.lock().unwrap(), vec!["after"]);
    }

    #[test]
    fn attach_requests_that_never_meet_a_session_stay_bounded() {
        let manager = PtyManager::new();
        for _ in 0..(MAX_PENDING_ATTACHES * 3) {
            manager.attach(Uuid::new_v4());
        }
        assert!(manager.pending_attaches.lock().unwrap().len() <= MAX_PENDING_ATTACHES);
    }

    #[test]
    fn closing_a_session_forgets_a_pending_attach_for_it() {
        let manager = PtyManager::new();
        let id = Uuid::new_v4();
        manager.attach(id);
        let _ = manager.close(id); // unknown session: error, but the entry must go
        assert!(!manager.pending_attaches.lock().unwrap().contains(&id));
    }

    #[test]
    fn write_to_unknown_session_fails() {
        let manager = PtyManager::new();
        let result = manager.write(Uuid::new_v4(), "echo hi\n");
        assert!(matches!(result, Err(PtyError::SessionNotFound)));
    }

    #[test]
    fn close_unknown_session_fails() {
        let manager = PtyManager::new();
        let result = manager.close(Uuid::new_v4());
        assert!(matches!(result, Err(PtyError::SessionNotFound)));
    }

    #[test]
    fn closing_a_session_removes_it() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        manager.spawn(session_id, dir.path(), |_| {}, || {}).unwrap();

        manager.close(session_id).unwrap();

        let result = manager.write(session_id, "echo hi\n");
        assert!(matches!(result, Err(PtyError::SessionNotFound)));
    }

    #[test]
    fn two_sessions_are_independent() {
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_a = Uuid::new_v4();
        let session_b = Uuid::new_v4();
        manager.spawn(session_a, dir.path(), |_| {}, || {}).unwrap();
        manager.spawn(session_b, dir.path(), |_| {}, || {}).unwrap();

        manager.close(session_a).unwrap();

        // Closing session_a must not affect session_b.
        assert!(manager.write(session_b, "echo still-alive\n").is_ok());
        manager.close(session_b).unwrap();
    }

    #[test]
    fn shell_exiting_on_its_own_calls_on_exit() {
        // Regression: the background reader thread used to just `break` and
        // silently vanish when the shell's end of the pty closed (user typed
        // `exit`, shell crashed, etc.) — nothing ever told the caller the
        // session had ended, so the frontend pane never closed even though
        // the shell process was long gone.
        let manager = PtyManager::new();
        let dir = tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let (exit_tx, exit_rx) = mpsc::channel::<()>();

        manager
            .spawn(session_id, dir.path(), |_| {}, move || {
                let _ = exit_tx.send(());
            })
            .unwrap();

        manager.attach(session_id); // exit, like output, is delivered once attached
        manager.write(session_id, "exit\n").unwrap();

        exit_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("on_exit should fire once the shell exits on its own");
    }
}
