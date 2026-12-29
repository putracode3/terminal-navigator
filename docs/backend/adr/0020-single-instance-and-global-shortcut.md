# ADR-0020: One running copy, and a global shortcut that belongs to the desktop

- **Status:** accepted
- **Date:** 2026-12-29
- **Drivers:** FR-26, NFR-1 (lightweight), ADR-0018 (Wayland's focus rules)

## Context

FR-26 wants one key that shows the app from anywhere. The author's desktop is GNOME 43 on Wayland, where an application cannot grab keys globally, and may not raise its own window.

Separately, nothing stopped a second copy of the app from starting. Both would hold the project list in memory and overwrite each other's changes.

## Options considered

- **A: `tauri-plugin-global-shortcut`.** Works on X11 only, so not here.
- **B: The `GlobalShortcuts` portal.** Not offered by GNOME 43. Worth another look after a desktop upgrade.
- **C: A custom shortcut of the desktop that runs the app again,** with the second start handing over to the running copy.
- For C, handing over with `tauri-plugin-single-instance` or with `zbus` directly. `zbus` is already in the tree, and the need is one name and one method.
- For C, the app could write the GNOME shortcut itself with `gsettings`. Rejected: it changes the user's desktop configuration, can collide with other shortcuts, and only covers GNOME. Settings shows the command to copy instead.

## Decision

**C, with `zbus`,** in `single_instance`.

1. The app owns the session bus name `com.dennysetiawisnugraha.TerminalNavigator`. A start that finds it taken calls `Activate(toggle)` there and exits, before Tauri or WebKit are loaded.
2. A plain second start shows the window. `--toggle` shows it, or minimizes it when it already has the focus.
3. **Raising:** ask the desktop first; if the window has no focus after 120 ms, hide it and show it again. Measured on GNOME 43: asking is ignored, because GNOME's custom shortcuts pass no activation token, while a window that newly appears gets the focus. It keeps its size, its maximized state and its terminals.
4. Development builds skip all this, so `tauri dev` can run next to the installed app. Without a session bus the app starts as before.

## Consequences

- Starting the app twice no longer gives two windows. That was never a supported way to work (see Context).
- The window comes back on the current workspace, and possibly on another monitor.
- Any program in the user's session can show or minimize the window. It can do nothing else through this interface.
- A test copy of a release build needs its own session bus (`dbus-run-session`), or it hands over to the copy in daily use.
