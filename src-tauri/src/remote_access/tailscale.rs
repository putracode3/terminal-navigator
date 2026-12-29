//! Publishing the local port inside the user's tailnet (ADR-0019, rule 2),
//! with `tailscale serve` in the foreground: the address exists only while
//! that process runs, so nothing stays published after the app is gone.
//! `tailscale funnel` must never be used here.

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Deserialize;

pub const HTTPS_PORT: u16 = 8443;
const START_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct StatusJson {
    #[serde(default)]
    backend_state: String,
    #[serde(rename = "Self")]
    this: Option<SelfJson>,
    cert_domains: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct SelfJson {
    #[serde(rename = "DNSName", default)]
    dns_name: String,
}

/// This computer's name in the tailnet.
pub fn host_name() -> Result<String, String> {
    let output = Command::new("tailscale")
        .args(["status", "--json"])
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "Tailscale is not installed on this computer.".to_string())?;
    parse_status(&output.stdout)
}

fn parse_status(json: &[u8]) -> Result<String, String> {
    let status: StatusJson =
        serde_json::from_slice(json).map_err(|_| "Tailscale did not report its status.".to_string())?;
    let name = status.this.map(|s| s.dns_name.trim_end_matches('.').to_lowercase()).unwrap_or_default();
    if status.backend_state != "Running" || name.is_empty() {
        return Err("Tailscale is not connected. Run: tailscale up".to_string());
    }
    if !status.cert_domains.unwrap_or_default().iter().any(|d| d.eq_ignore_ascii_case(&name)) {
        return Err("HTTPS certificates are not enabled for your tailnet (Tailscale admin console, DNS page).".to_string());
    }
    Ok(name)
}

fn explain(output: &str) -> String {
    if output.contains("operator") || output.contains("denied") {
        return "Tailscale needs your permission once. Run in a terminal: sudo tailscale set --operator=$USER".to_string();
    }
    let output = output.trim();
    if output.is_empty() {
        "Tailscale could not publish the address.".to_string()
    } else {
        format!("Tailscale could not publish the address: {output}")
    }
}

/// The process until it has been reaped, so its pid is only ever signalled
/// while it is still ours.
type Running = Arc<Mutex<Option<Child>>>;

fn terminate(running: &Running) {
    if let Some(child) = running.lock().unwrap().as_mut() {
        #[cfg(unix)]
        unsafe {
            libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
        }
        #[cfg(not(unix))]
        let _ = child.kill();
    }
}

/// A running `tailscale serve`; dropping it ends the publication.
pub struct Published(Running);

impl Drop for Published {
    fn drop(&mut self) {
        terminate(&self.0);
    }
}

/// Publishes `http://127.0.0.1:<port>` and waits until it is reachable.
/// `on_end` runs if the process ends after that, for whatever reason.
pub fn publish(port: u16, on_end: impl FnOnce() + Send + 'static) -> Result<Published, String> {
    let running = Running::default();
    let seen = Arc::new(Mutex::new(String::new()));
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let (thread_running, thread_seen) = (Arc::clone(&running), Arc::clone(&seen));
    // One thread for the process's whole life: PDEATHSIG fires when the
    // *thread* that started it ends.
    thread::spawn(move || {
        let output = match start(port) {
            Ok((child, output)) => {
                *thread_running.lock().unwrap() = Some(child);
                output
            }
            Err(e) => {
                let _ = tx.send(Err(format!("Could not start Tailscale: {e}")));
                return;
            }
        };
        let mut published = false;
        // Reading goes on after that: a full pipe would block the process.
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if !published {
                published = line.contains("Available within your tailnet");
                let mut seen = thread_seen.lock().unwrap();
                seen.push_str(&line);
                seen.push('\n');
                if published {
                    let _ = tx.send(Ok(()));
                }
            }
        }
        if let Some(mut child) = thread_running.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if published {
            on_end();
        } else {
            let _ = tx.send(Err(explain(&thread_seen.lock().unwrap())));
        }
    });
    match rx.recv_timeout(START_TIMEOUT) {
        Ok(result) => result.map(|()| Published(running)),
        // It waits for something, such as Serve being enabled for the tailnet;
        // its output says for what.
        Err(_) => {
            terminate(&running);
            let output = seen.lock().unwrap().clone();
            Err(explain(&output))
        }
    }
}

fn start(port: u16) -> std::io::Result<(Child, std::io::PipeReader)> {
    let (reader, writer) = std::io::pipe()?;
    let mut command = Command::new("tailscale");
    command
        .args(["serve", &format!("--https={HTTPS_PORT}"), &format!("http://127.0.0.1:{port}")])
        .stdin(Stdio::null())
        .stdout(writer.try_clone()?)
        .stderr(writer);
    #[cfg(target_os = "linux")]
    unsafe {
        use std::os::unix::process::CommandExt;
        command.pre_exec(|| {
            // Do not outlive the app, not even after a crash.
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) == 0 {
                Ok(())
            } else {
                Err(std::io::Error::last_os_error())
            }
        });
    }
    Ok((command.spawn()?, reader))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(state: &str, certs: &str) -> Vec<u8> {
        format!(r#"{{"BackendState":"{state}","Self":{{"DNSName":"Laptop.tail1.ts.net."}},"CertDomains":{certs}}}"#).into()
    }

    #[test]
    fn reads_this_computers_name() {
        let json = status("Running", r#"["laptop.tail1.ts.net"]"#);
        assert_eq!(parse_status(&json).unwrap(), "laptop.tail1.ts.net");
    }

    #[test]
    fn says_what_is_missing() {
        assert!(parse_status(&status("Stopped", "null")).unwrap_err().contains("tailscale up"));
        assert!(parse_status(&status("Running", "null")).unwrap_err().contains("HTTPS"));
        assert!(parse_status(b"").is_err());
        assert!(explain("Access denied: serve config denied").contains("--operator"));
    }
}
