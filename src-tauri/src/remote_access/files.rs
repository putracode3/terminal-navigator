//! FR-30: the computer's folders and files on the phone. What the phone may
//! ask for, and when, is decided in `server`; this is the work itself.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Enough to begin a transfer; one that has begun may take longer.
pub const TICKET_LIFETIME: Duration = Duration::from_secs(60);
/// More would be slow to send, and nobody scrolls through them on a phone.
const MAX_ENTRIES: usize = 1000;
/// Left free on the computer's disk by an upload.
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
    let file = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(path)?;
    let about = file.metadata()?;
    if !about.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok((file, about.len()))
}

/// A name for one file in the folder, not a way out of it.
pub fn is_file_name(name: &str) -> bool {
    !matches!(name, "" | "." | "..") && name.len() <= MAX_NAME_BYTES && !name.contains(['/', '\0'])
}

/// A file being received. Dropped before `finish`, it is deleted again, so
/// that no half file stays however the transfer ends.
#[derive(Debug)]
pub struct Incoming {
    path: PathBuf,
    finished: bool,
}

impl Incoming {
    /// Creates a file with this name, or "name (1)" and so on if that is
    /// taken. Never opens one that exists.
    pub fn create(folder: &Path, name: &str) -> io::Result<(Self, std::fs::File)> {
        if !folder.is_absolute() || !is_file_name(name) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let (stem, extension) = match name.rfind('.') {
            Some(dot) if dot > 0 => name.split_at(dot),
            _ => (name, ""),
        };
        for n in 0..1000 {
            let candidate = if n == 0 { name.to_string() } else { format!("{stem} ({n}){extension}") };
            let path = folder.join(candidate);
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => return Ok((Self { path, finished: false }, file)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e),
            }
        }
        Err(io::ErrorKind::AlreadyExists.into())
    }

    /// Keeps the file and returns the name it got.
    pub fn finish(mut self) -> String {
        self.finished = true;
        self.path.file_name().unwrap_or_default().to_string_lossy().into_owned()
    }
}

impl Drop for Incoming {
    fn drop(&mut self) {
        if !self.finished {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Whether a file of this size may and can be put into the folder, with some
/// room left on the disk.
pub fn can_receive(folder: &Path, bytes: u64) -> io::Result<()> {
    let path = std::ffi::CString::new(folder.as_os_str().as_bytes())?;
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
    for byte in path.file_name().unwrap_or_default().as_bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(byte) {
            header.push(*byte as char);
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
pub struct Tickets(HashMap<Uuid, (Uuid, Instant, Transfer)>);

impl Tickets {
    pub fn issue(&mut self, device: Uuid, transfer: Transfer, now: Instant) -> Uuid {
        self.0.retain(|_, (_, until, _)| *until > now);
        let ticket = Uuid::new_v4();
        self.0.insert(ticket, (device, now + TICKET_LIFETIME, transfer));
        ticket
    }

    /// Only for the device it was issued to. An upload only once; a download
    /// may be fetched again, as some browsers do to save it.
    pub fn redeem(&mut self, ticket: Uuid, device: Uuid, now: Instant) -> Option<Transfer> {
        if !self.0.get(&ticket).is_some_and(|(owner, until, _)| *owner == device && *until > now) {
            return None;
        }
        match &self.0.get(&ticket)?.2 {
            download @ Transfer::Download(_) => Some(download.clone()),
            Transfer::Upload { .. } => self.0.remove(&ticket).map(|(_, _, upload)| upload),
        }
    }

    /// The phone was locked: what has not begun may not begin any more.
    pub fn revoke(&mut self, device: Uuid) {
        self.0.retain(|_, (owner, _, _)| *owner != device);
    }
}

#[cfg(test)]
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
        let name = |name| Incoming::create(dir.path(), name).unwrap().0.finish();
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
        drop(Incoming::create(dir.path(), "a").unwrap());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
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
        let (mut tickets, me, now) = (Tickets::default(), Uuid::new_v4(), Instant::now());
        let transfer = Transfer::Upload { folder: "/a".into(), name: "b".into() };
        let ticket = tickets.issue(me, transfer.clone(), now);
        assert_eq!(tickets.redeem(ticket, Uuid::new_v4(), now), None);
        assert_eq!(tickets.redeem(ticket, me, now), Some(transfer.clone()));
        assert_eq!(tickets.redeem(ticket, me, now), None, "an upload only once");
        let download = tickets.issue(me, Transfer::Download("/a".into()), now);
        assert!(tickets.redeem(download, me, now).is_some() && tickets.redeem(download, me, now).is_some());
        let late = tickets.issue(me, transfer.clone(), now);
        assert_eq!(tickets.redeem(late, me, now + TICKET_LIFETIME), None);
        let revoked = tickets.issue(me, transfer, now);
        tickets.revoke(me);
        assert_eq!(tickets.redeem(revoked, me, now), None);
    }
}
