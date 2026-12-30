//! FR-30: the computer's folders and files on the phone. What the phone may
//! ask for, and when, is decided in `server`; this is the work itself.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::fs::OpenOptions;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Enough to begin a transfer; one that has begun may take longer.
pub const TICKET_LIFETIME: Duration = Duration::from_secs(60);
/// More would be slow to send, and nobody scrolls through them on a phone.
const MAX_ENTRIES: usize = 1000;
/// Left free on the computer's disk by an upload.
#[cfg(unix)]
const RESERVE: u64 = 200 * 1024 * 1024;
const MAX_NAME_BYTES: usize = 255;

/// Where to look, as the phone says it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Home,
    /// Where this terminal's shell is now.
    Pane(Uuid),
    Folder(PathBuf),
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Entry {
    pub name: String,
    pub folder: bool,
    pub size: u64,
    /// Seconds since 1970.
    pub modified: u64,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Listing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<Entry>,
    /// Entries left out because there are too many.
    pub more: usize,
}

/// Folders first, then by name. Leaves out what is neither a folder nor a
/// file, and names that are not UTF-8, which the phone could not ask for.
pub fn list(path: &Path, hidden: bool) -> io::Result<Listing> {
    let text = path.to_str().filter(|_| path.is_absolute()).ok_or(io::ErrorKind::InvalidInput)?;
    let mut entries: Vec<Entry> = std::fs::read_dir(path)?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name().into_string().ok()?;
            if !hidden && name.starts_with('.') {
                return None;
            }
            // Follows links, so that a link to a folder can be opened.
            let about = std::fs::metadata(entry.path()).ok()?;
            if !about.is_dir() && !about.is_file() {
                return None;
            }
            let modified = about.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            Some(Entry { name, folder: about.is_dir(), size: if about.is_dir() { 0 } else { about.len() }, modified })
        })
        .collect();
    entries.sort_by_cached_key(|e| (Reverse(e.folder), e.name.to_lowercase(), e.name.clone()));
    let more = entries.len().saturating_sub(MAX_ENTRIES);
    entries.truncate(MAX_ENTRIES);
    let parent = path.parent().and_then(Path::to_str).map(str::to_string);
    Ok(Listing { path: text.to_string(), parent, entries, more })
}

/// An ordinary file and its size. Never waits, which opening a named pipe
/// otherwise does.
pub fn open(path: &Path) -> io::Result<(std::fs::File, u64)> {
    if !path.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NONBLOCK);
    let file = options.open(path)?;
    let about = file.metadata()?;
    if !about.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok((file, about.len()))
}

/// A name for one file in the folder, not a way out of it.
pub fn is_file_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    matches!((parts.next(), parts.next()), (Some(Component::Normal(part)), None) if part == name)
        && name.len() <= MAX_NAME_BYTES
        && !name.contains('\0')
}

/// Parts of files being received now.
static UNFINISHED: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

/// For when the app closes, which ends transfers without dropping them.
pub fn remove_unfinished() {
    for part in UNFINISHED.lock().unwrap().take().unwrap_or_default() {
        let _ = std::fs::remove_file(part);
    }
}

/// A file being received. Until `finish` it has a hidden name of its own, so
/// that part of a file never looks like all of it; dropped before that, it is
/// deleted.
#[derive(Debug)]
pub struct Incoming {
    part: PathBuf,
    folder: PathBuf,
    name: String,
}

impl Incoming {
    pub fn create(folder: &Path, name: &str) -> io::Result<(Self, std::fs::File)> {
        if !folder.is_absolute() || !is_file_name(name) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let part = folder.join(format!(".{}.part", Uuid::new_v4()));
        let file = OpenOptions::new().write(true).create_new(true).open(&part)?;
        UNFINISHED.lock().unwrap().get_or_insert_default().insert(part.clone());
        Ok((Self { part, folder: folder.into(), name: name.into() }, file))
    }

    /// Gives the file its name, or "name (1)" and so on if that is taken, and
    /// returns it. Never replaces a file that exists.
    pub fn finish(self) -> io::Result<String> {
        let (stem, extension) = match self.name.rfind('.') {
            Some(dot) if dot > 0 => self.name.split_at(dot),
            _ => (self.name.as_str(), ""),
        };
        for n in 0..1000 {
            let name = if n == 0 { self.name.clone() } else { format!("{stem} ({n}){extension}") };
            let path = self.folder.join(&name);
            // Renaming replaces what is there, so an empty file of our own
            // takes the name first.
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
            if let Err(e) = std::fs::rename(&self.part, &path) {
                let _ = std::fs::remove_file(&path);
                return Err(e);
            }
            return Ok(name);
        }
        Err(io::ErrorKind::AlreadyExists.into())
    }
}

impl Drop for Incoming {
    fn drop(&mut self) {
        // Not there any more after `finish`.
        let _ = std::fs::remove_file(&self.part);
        if let Some(parts) = UNFINISHED.lock().unwrap().as_mut() {
            parts.remove(&self.part);
        }
    }
}

/// Whether a file of this size may and can be put into the folder, with some
/// room left on the disk.
#[cfg(unix)]
pub fn can_receive(folder: &Path, bytes: u64) -> io::Result<()> {
    let path = std::ffi::CString::new(std::os::unix::ffi::OsStrExt::as_bytes(folder.as_os_str()))?;
    let mut about = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `path` ends with a NUL, and `about` is read only after success.
    let about = unsafe {
        if libc::access(path.as_ptr(), libc::W_OK | libc::X_OK) != 0 {
            return Err(io::Error::last_os_error());
        }
        if libc::statvfs(path.as_ptr(), about.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error());
        }
        about.assume_init()
    };
    #[allow(clippy::unnecessary_cast)] // Their size differs between systems.
    let free = (about.f_bavail as u64).saturating_mul(about.f_frsize as u64);
    if bytes.saturating_add(RESERVE) > free {
        return Err(io::ErrorKind::StorageFull.into());
    }
    Ok(())
}

/// Elsewhere it shows when the file is created or written.
#[cfg(not(unix))]
pub fn can_receive(folder: &Path, _bytes: u64) -> io::Result<()> {
    std::fs::read_dir(folder).map(|_| ())
}

/// For a preview. Everything else is only ever saved; SVG too, as it can hold
/// scripts.
pub fn mime(path: &Path) -> &'static str {
    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        _ => "application/octet-stream",
    }
}

/// Makes the browser save the file, never show it as a page of this address.
pub fn disposition(path: &Path) -> String {
    let mut header = "attachment; filename*=UTF-8''".to_string();
    for byte in path.file_name().unwrap_or_default().to_string_lossy().bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            header.push(byte as char);
        } else {
            header.push_str(&format!("%{byte:02X}"));
        }
    }
    header
}

#[derive(Debug, Clone, PartialEq)]
pub enum Transfer {
    Download(PathBuf),
    Upload { folder: PathBuf, name: String },
}

/// Transfers go over HTTP, but whether they are allowed is known only to the
/// phone's WebSocket connection. It hands out a ticket for each one.
#[derive(Default)]
pub struct Tickets(HashMap<Uuid, Ticket>);

struct Ticket {
    device: Uuid,
    connection: Uuid,
    until: Instant,
    transfer: Transfer,
}

impl Tickets {
    pub fn issue(&mut self, device: Uuid, connection: Uuid, transfer: Transfer, now: Instant) -> Uuid {
        self.0.retain(|_, t| t.until > now);
        let ticket = Uuid::new_v4();
        self.0.insert(ticket, Ticket { device, connection, until: now + TICKET_LIFETIME, transfer });
        ticket
    }

    /// Only for the device it was issued to. An upload only once; a download
    /// may be fetched again, as some browsers do to save it.
    pub fn redeem(&mut self, ticket: Uuid, device: Uuid, now: Instant) -> Option<Transfer> {
        let transfer = &self.0.get(&ticket).filter(|t| t.device == device && t.until > now)?.transfer;
        match transfer {
            download @ Transfer::Download(_) => Some(download.clone()),
            Transfer::Upload { .. } => self.0.remove(&ticket).map(|t| t.transfer),
        }
    }

    /// The connection was locked or has ended: what has not begun may not
    /// begin any more.
    pub fn revoke(&mut self, connection: Uuid) {
        self.0.retain(|_, t| t.connection != connection);
    }
}

// They need links, sockets and pipes.
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn lists_folders_first_and_leaves_out_hidden_and_special_ones() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["b.txt", "A.txt", ".env"] {
            std::fs::write(dir.path().join(name), "12345").unwrap();
        }
        std::fs::create_dir(dir.path().join("z")).unwrap();
        std::os::unix::fs::symlink("z", dir.path().join("link")).unwrap();
        std::os::unix::fs::symlink("nowhere", dir.path().join("broken")).unwrap();
        let _socket = std::os::unix::net::UnixListener::bind(dir.path().join("socket")).unwrap();
        let names = |hidden| -> Vec<_> { list(dir.path(), hidden).unwrap().entries.into_iter().map(|e| (e.name, e.folder, e.size)).collect() };
        let entry = |name: &str, folder, size| (name.to_string(), folder, size);
        let seen = [entry("link", true, 0), entry("z", true, 0), entry("A.txt", false, 5), entry("b.txt", false, 5)];
        assert_eq!(names(false), seen);
        assert!(names(true).contains(&entry(".env", false, 5)));
        assert_eq!(list(dir.path(), false).unwrap().parent.as_deref(), dir.path().parent().unwrap().to_str());
        assert_eq!(list(Path::new("/"), false).unwrap().parent, None);
        assert!(list(Path::new("relative"), false).is_err());
    }

    #[test]
    fn says_how_many_entries_were_left_out() {
        let dir = tempfile::tempdir().unwrap();
        for n in 0..MAX_ENTRIES + 3 {
            std::fs::write(dir.path().join(n.to_string()), "").unwrap();
        }
        let listing = list(dir.path(), false).unwrap();
        assert_eq!((listing.entries.len(), listing.more), (MAX_ENTRIES, 3));
    }

    #[test]
    fn opens_only_ordinary_files() {
        let dir = tempfile::tempdir().unwrap();
        let pipe = dir.path().join("pipe");
        assert!(std::process::Command::new("mkfifo").arg(&pipe).status().unwrap().success());
        assert!(open(&pipe).is_err(), "and does not wait for a writer");
        assert!(open(dir.path()).is_err());
        assert!(open(Path::new("/dev/zero")).is_err());
        std::fs::write(dir.path().join("a"), "123").unwrap();
        assert_eq!(open(&dir.path().join("a")).unwrap().1, 3);
    }

    #[test]
    fn a_received_file_never_replaces_another_or_leaves_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.tar.gz"), "old").unwrap();
        std::os::unix::fs::symlink("elsewhere", dir.path().join("link")).unwrap();
        let name = |name| Incoming::create(dir.path(), name).unwrap().0.finish().unwrap();
        assert_eq!(name("a.tar.gz"), "a.tar (1).gz");
        assert_eq!(name("a.tar.gz"), "a.tar (2).gz");
        assert_eq!(name("link"), "link (1)", "not through a link either");
        assert_eq!([name(".env"), name(".env")], [".env", ".env (1)"]);
        assert_eq!(std::fs::read(dir.path().join("a.tar.gz")).unwrap(), b"old");
        for bad in ["", ".", "..", "../a", "a/b", "/etc/a", "a\0", &"a".repeat(256)] {
            assert!(Incoming::create(dir.path(), bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn an_unfinished_file_is_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let names = || -> Vec<_> { std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect() };
        let (incoming, _) = Incoming::create(dir.path(), "a").unwrap();
        assert!(names()[0].ends_with(".part") && names().len() == 1, "its name says that it is not all there");
        drop(incoming);
        assert!(names().is_empty());

        // The app closes: nothing is dropped any more.
        let (incoming, _) = Incoming::create(dir.path(), "a").unwrap();
        let part = incoming.part.clone();
        std::mem::forget(incoming);
        // Not `remove_unfinished`: other tests are receiving files too.
        assert!(UNFINISHED.lock().unwrap().as_ref().unwrap().contains(&part));

        let (gone, _) = Incoming::create(dir.path(), "b").unwrap();
        std::fs::remove_file(&gone.part).unwrap();
        assert!(gone.finish().is_err());
        assert!(!dir.path().join("b").exists(), "nor an empty one");
    }

    #[test]
    fn says_beforehand_when_a_file_cannot_be_received() {
        let dir = tempfile::tempdir().unwrap();
        let kind = |path: &Path, bytes| can_receive(path, bytes).unwrap_err().kind();
        assert_eq!(kind(dir.path(), u64::MAX), io::ErrorKind::StorageFull);
        assert_eq!(kind(Path::new("/does/not/exist"), 1), io::ErrorKind::NotFound);
        assert_eq!(kind(Path::new("/proc/1"), 1), io::ErrorKind::PermissionDenied);
    }

    #[test]
    fn a_name_cannot_break_out_of_its_header() {
        assert_eq!(disposition(Path::new("/a/r\u{e9}s \"1\"\r\n.txt")), "attachment; filename*=UTF-8''r%C3%A9s%20%221%22%0D%0A.txt");
        assert_eq!(mime(Path::new("a.PNG")), "image/png");
        assert_eq!([mime(Path::new("a.svg")), mime(Path::new("a.html"))], ["application/octet-stream"; 2]);
    }

    #[test]
    fn a_ticket_is_for_one_device_and_a_minute() {
        let (mut tickets, now) = (Tickets::default(), Instant::now());
        let (me, here) = (Uuid::new_v4(), Uuid::new_v4());
        let transfer = Transfer::Upload { folder: "/a".into(), name: "b".into() };
        let ticket = tickets.issue(me, here, transfer.clone(), now);
        assert_eq!(tickets.redeem(ticket, Uuid::new_v4(), now), None);
        assert_eq!(tickets.redeem(ticket, me, now), Some(transfer.clone()));
        assert_eq!(tickets.redeem(ticket, me, now), None, "an upload only once");
        let download = tickets.issue(me, here, Transfer::Download("/a".into()), now);
        assert!(tickets.redeem(download, me, now).is_some() && tickets.redeem(download, me, now).is_some());
        let late = tickets.issue(me, here, transfer.clone(), now);
        assert_eq!(tickets.redeem(late, me, now + TICKET_LIFETIME), None);
        let [revoked, other] = [here, Uuid::new_v4()].map(|connection| tickets.issue(me, connection, transfer.clone(), now));
        tickets.revoke(here);
        assert_eq!(tickets.redeem(revoked, me, now), None);
        assert!(tickets.redeem(other, me, now).is_some(), "the phone's other connections go on");
    }
}
