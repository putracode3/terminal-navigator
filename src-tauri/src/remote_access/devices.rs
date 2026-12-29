//! Paired phones (ADR-0019, rule 4), in `remote.json`. Only the hash of a
//! device's token is stored, so the file does not let its reader connect.

use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::secret;

/// A phone not used for this long has to be paired again: a lost or sold one
/// must not keep its access for ever.
const UNUSED_LIMIT: Duration = Duration::days(60);
/// How exactly the last use is kept on disk.
const USE_RESOLUTION: Duration = Duration::days(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: Uuid,
    pub name: String,
    token_hash: String,
    pub paired_at: DateTime<Utc>,
    last_used: DateTime<Utc>,
}

#[derive(Default, Serialize, Deserialize)]
struct File {
    devices: Vec<Device>,
}

pub struct Devices {
    path: PathBuf,
    list: Vec<Device>,
}

impl Devices {
    /// A missing or damaged file means no paired devices: phones then have to
    /// be paired again, and nothing is let in by mistake.
    pub fn load(path: PathBuf) -> Self {
        let list = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<File>(&bytes).ok())
            .unwrap_or_default()
            .devices;
        Self { path, list }
    }

    /// Adds a device and returns its token, which exists nowhere else.
    pub fn add(&mut self, name: String) -> std::io::Result<String> {
        let token = secret::generate();
        let mut list = self.list.clone();
        let now = Utc::now();
        list.push(Device { id: Uuid::new_v4(), name, token_hash: secret::hash(&token), paired_at: now, last_used: now });
        self.save(list)?;
        Ok(token)
    }

    pub fn authenticate(&mut self, token: &str) -> Option<Uuid> {
        self.authenticate_at(token, Utc::now())
    }

    fn authenticate_at(&mut self, token: &str, now: DateTime<Utc>) -> Option<Uuid> {
        let hash = secret::hash(token);
        let device = self.list.iter_mut().find(|d| d.token_hash == hash)?;
        let (id, unused) = (device.id, now - device.last_used);
        if unused > UNUSED_LIMIT {
            let _ = self.remove(id);
            return None;
        }
        if unused > USE_RESOLUTION {
            device.last_used = now;
            if let Err(e) = self.save(self.list.clone()) {
                eprintln!("warning: could not save the last use of a phone: {e}");
            }
        }
        Some(id)
    }

    /// The device is refused from now on even if saving fails; the error
    /// means it would be let in again after a restart.
    pub fn remove(&mut self, id: Uuid) -> std::io::Result<()> {
        self.list.retain(|d| d.id != id);
        self.save(self.list.clone())
    }

    pub fn list(&self) -> &[Device] {
        &self.list
    }

    fn save(&mut self, list: Vec<Device>) -> std::io::Result<()> {
        let file = File { devices: list };
        write_private(&self.path, &serde_json::to_vec_pretty(&file)?)?;
        self.list = file.devices;
        Ok(())
    }
}

/// Replaces the file in one step, readable by its owner only from the start.
fn write_private(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&tmp)?.write_all(contents)?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_paired_device_is_recognised_after_a_restart_and_its_token_is_not_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("remote.json");
        let token = Devices::load(path.clone()).add("Phone".into()).unwrap();

        let mut devices = Devices::load(path.clone());
        let id = devices.list()[0].id;
        assert_eq!(devices.authenticate(&token), Some(id));
        assert_eq!(devices.authenticate("other"), None);
        assert!(!std::fs::read_to_string(&path).unwrap().contains(&token));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn a_removed_device_is_refused_now_and_after_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("remote.json");
        let mut devices = Devices::load(path.clone());
        let (gone, kept) = (devices.add("A".into()).unwrap(), devices.add("B".into()).unwrap());
        let id = devices.authenticate(&gone).unwrap();
        devices.remove(id).unwrap();
        for mut devices in [devices, Devices::load(path)] {
            assert_eq!(devices.authenticate(&gone), None);
            assert!(devices.authenticate(&kept).is_some());
        }
    }

    #[test]
    fn a_phone_unused_for_sixty_days_has_to_be_paired_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("remote.json");
        let mut devices = Devices::load(path.clone());
        let token = devices.add("Phone".into()).unwrap();
        let day = |n| Utc::now() + chrono::Duration::days(n);
        assert!(devices.authenticate_at(&token, day(50)).is_some(), "using it starts the time again");
        let mut reloaded = Devices::load(path);
        assert!(reloaded.authenticate_at(&token, day(100)).is_some());
        assert!(reloaded.authenticate_at(&token, day(161)).is_none());
    }

    #[test]
    fn a_damaged_file_lets_nobody_in() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("remote.json");
        std::fs::write(&path, "{ broken").unwrap();
        assert!(Devices::load(path).list().is_empty());
    }

    #[test]
    fn a_device_that_cannot_be_saved_is_not_paired() {
        let mut devices = Devices::load(PathBuf::from("/nonexistent/remote.json"));
        assert!(devices.add("Phone".into()).is_err());
        assert!(devices.list().is_empty());
    }
}
