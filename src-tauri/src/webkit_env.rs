//! WebKitGTK rendering workaround (ADR-0017).
//!
//! Debugger session 2026-12-21: with two split panes open, the left pane
//! sometimes showed a copy of the *right* pane's text, shifted by exactly
//! one pane width. Nothing in xterm.js's DOM renderer can put one session's
//! text inside another session's element; the fixed offset is the signature
//! of the compositor reusing a GPU-rasterized tile that belonged to another
//! layer without clearing it first. It shows because the window is
//! transparent (ADR-0012), so no opaque paint hides the stale pixels. The
//! setup was WebKitGTK 2.50.6 (Skia GPU rasterization) on an AMD GPU under
//! Wayland. Another Tauri app with a transparent window on AMD reported the
//! same class of artifact, and the workaround there was the variable below.
//!
//! Skia then rasterizes tiles on the CPU. Compositing (incl. FR-14's
//! `backdrop-filter`) stays on the GPU.
//!
//! The variable must be in the environment before WebKit initializes, so
//! [`apply`] runs first thing in `run()`, while the process is still
//! single-threaded.

use std::ffi::OsString;
use std::sync::atomic::{AtomicBool, Ordering};

/// WebKitGTK's own switch (present in 2.50's libwebkit2gtk-4.1 binary).
pub const CPU_RENDERING_VAR: &str = "WEBKIT_SKIA_ENABLE_CPU_RENDERING";

/// Set to `1` to keep WebKit's default GPU rasterization (opt out of this
/// workaround), e.g. to check whether a newer WebKitGTK fixed the bug.
pub const OPT_OUT_VAR: &str = "TERMINAL_NAVIGATOR_GPU_RASTER";

/// True only when *this app* injected [`CPU_RENDERING_VAR`], so it can be
/// kept out of the shells it spawns. A value the user exported themselves is
/// theirs, and passes through untouched.
static APPLIED_BY_APP: AtomicBool = AtomicBool::new(false);

/// Whether the workaround should be injected, given a way to read the
/// environment. A value the user already set wins, and so does the opt-out.
pub fn should_apply(get: impl Fn(&str) -> Option<OsString>) -> bool {
    if get(CPU_RENDERING_VAR).is_some() {
        return false;
    }
    get(OPT_OUT_VAR).is_none_or(|v| v != "1")
}

/// Injects the workaround into this process's environment. Linux only:
/// WebKitGTK is the Linux webview; other platforms use other engines.
pub fn apply() {
    if cfg!(target_os = "linux") && should_apply(|k| std::env::var_os(k)) {
        // SAFETY: called first thing in `run()`, before Tauri, GTK or WebKit
        // start any thread, so nothing reads the environment concurrently.
        unsafe {
            std::env::set_var(CPU_RENDERING_VAR, "1");
        }
        APPLIED_BY_APP.store(true, Ordering::SeqCst);
    }
}

/// The workaround is for this app's own webview, not for programs the user
/// runs in its terminals (another WebKitGTK app started from a pane would
/// otherwise inherit CPU rasterization).
pub fn strip_from(cmd: &mut portable_pty::CommandBuilder) {
    if APPLIED_BY_APP.load(Ordering::SeqCst) {
        cmd.env_remove(CPU_RENDERING_VAR);
    }
}

#[cfg(test)]
pub(crate) fn mark_applied_for_test() {
    APPLIED_BY_APP.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let owned: Vec<(String, String)> =
            pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        move |k| owned.iter().find(|(key, _)| key == k).map(|(_, v)| OsString::from(v))
    }

    #[test]
    fn applies_on_a_clean_environment() {
        assert!(should_apply(env(&[])));
    }

    #[test]
    fn a_value_the_user_already_set_wins() {
        assert!(!should_apply(env(&[(CPU_RENDERING_VAR, "0")])));
        assert!(!should_apply(env(&[(CPU_RENDERING_VAR, "1")])));
    }

    #[test]
    fn the_opt_out_keeps_gpu_rasterization() {
        assert!(!should_apply(env(&[(OPT_OUT_VAR, "1")])));
    }

    #[test]
    fn an_opt_out_other_than_1_does_not_opt_out() {
        assert!(should_apply(env(&[(OPT_OUT_VAR, "0")])));
        assert!(should_apply(env(&[(OPT_OUT_VAR, "")])));
    }
}
