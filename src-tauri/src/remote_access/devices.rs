//! Paired phones (ADR-0019, rule 4), in `remote.json`. Only the hash of a
//! device's token is stored, so the file does not let its reader connect.

use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::secret;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: Uuid,
    pub name: String,
    token_hash: String,
    pub paired_at: DateTime<Utc>,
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
        list.push(Device { id: Uuid::new_v4(), name, token_hash: secret::hash(&token), paired_at: Utc::now() });
        self.save(list)?;
        Ok(token)
    }

    pub fn authenticate(&self, token: &str) -> Option<Uuid> {
        let hash = secret::hash(token);
        self.list.iter().find(|d| d.token_hash == hash).map(|d| d.id)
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

        let devices = Devices::load(path.clone());
        assert_eq!(devices.authenticate(&token), Some(devices.list()[0].id));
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
        devices.remove(devices.authenticate(&gone).unwrap()).unwrap();
        for devices in [devices, Devices::load(path)] {
            assert_eq!(devices.authenticate(&gone), None);
            assert!(devices.authenticate(&kept).is_some());
        }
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
