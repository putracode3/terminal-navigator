# ADR-0019: Remote access from a phone: a web page served over Tailscale, with per-device pairing

- **Status:** accepted by the author 2026-12-29 (Tailscale, web page first, typing included). Steps 1 to 3 of Delivery are built.
- **Date:** 2026-12-29
- **Drivers:** FR-24 (draft), NFR-3 (no transmission of project data), NFR-6 (well-documented libraries), NFR-7, CON-1, CON-4

## Context

The author wants to use this app's terminals from an Android phone, "possibly with an APK". Today nothing in the app listens on a network.

What exists and matters:

- A shell session belongs to `pty_manager`, whose output goes to exactly one receiver, the desktop window. A second viewer needs output delivered to several receivers.
- The screen contents live only in the desktop's xterm.js. The backend keeps no scrollback to show a phone that connects later.
- A pty has one size. A phone is much narrower than a desktop pane.
- Closing the app ends every shell (ADR-0007, ADR-0015), so remote use needs the computer awake and the app open.
- The author's computer already runs Tailscale. The Android SDK and JDK 17 are installed; the NDK and the Rust Android targets, which a Tauri APK needs, are not.

## Options considered

### How the phone reaches the computer

- **A: Tailscale.** The app listens on `127.0.0.1` only and `tailscale serve` publishes it inside the user's tailnet, with a valid HTTPS certificate. Works at home and away, nothing is open to the local network or the internet, and the encryption is not ours to get wrong. Needs the Tailscale app on the phone, and a one-time permission to run `tailscale serve`.
- **B: Listen on the local network.** No Tailscale needed, but works only on the same Wi-Fi, everyone on it can reach the port, and we must supply the encryption: a self-signed certificate that browsers warn about, or an APK that pins it.
- **C: A relay server.** Works everywhere, but needs a server to run and trust. Conflicts with NFR-3 and CON-4.
- **D: SSH.** Mature, but the phone would open new shells instead of this app's panes, and this computer has no SSH server.

### What runs on the phone

- **E: A web page** the app serves itself, installable on the home screen. Reuses xterm.js and the design tokens. One thing to build and update; the page always matches the app's version.
- **F: An APK** (Tauri Android). Needs the NDK (several GB), signing, and installing each update by hand. Gains: notifications while closed, and certificate pinning if B were chosen.

## Decision

**A and E first. F later, only if notifications on the phone turn out to be worth it;** it could wrap the same page.

Security rules, all required for the first version:

1. **Off by default.** While off, no socket exists. While on, the Title Bar shows it, with the number of connected devices.
2. **Loopback only.** The listener binds to `127.0.0.1`, never to another address. `tailscale funnel`, which would publish to the internet, is never used, and requests marked as coming through it are refused.
3. **Being in the tailnet is not permission.** A tailnet can be shared with other people and machines. Each phone must be paired: the desktop shows a QR code with a one-time secret, valid for 2 minutes, and the user confirms the device's name on the desktop.
4. A paired device holds a random 256-bit token in a `Secure`, `HttpOnly`, `SameSite=Strict` cookie. The computer stores only its hash. Devices are listed in Settings and can be removed, which also disconnects them at once. One not used for 60 days has to be paired again.
5. WebSocket requests with a foreign `Origin` or an unexpected `Host` are refused, so that a web page opened on the phone or the computer cannot reach the terminal.
6. Pairing attempts are limited, and refused attempts are shown on the desktop.
7. **View only until unlocked.** A phone starts out reading. Typing is switched on per connection with a button, and ends after 10 minutes without input. The computer enforces this, not the page, and accepts input only for a terminal on the phone's screen (FR-29: one of the open tab's panes). Opening a project from the phone, which runs its setup commands, needs the same unlocking (FR-29), and so do adding a pane and closing one or a whole tab, which stops what runs there. It guards against accidents and a phone left lying open, not against someone holding the unlocked phone: remove the phone in Settings for that. Files (FR-30) follow the same rule, looking at them included: a home folder holds keys and passwords. *(Amended 2026-12-30: requests the page makes by itself, reading a folder again and the next file of a queue, do not count as input.)*
8. The phone gets pane contents, the arrangement of panes, tab names, the names of all projects and sidebar folders (FR-29) and the name of each pane's folder. Setup commands and notes, which can hold secrets, are not sent. *Amended 2026-12-29 (FR-30):* while typing is unlocked, the phone may also ask for any folder's contents and any file, with paths.
9. A `security-auditor` pass is part of the feature, not a follow-up.

How it works:

- New module `remote_access` (HTTP and WebSocket server, pairing, device list). It depends on `pty_manager`; nothing depends on it.
- `pty_manager` delivers output to several receivers. A phone that lags too far behind is dropped and then gets a new snapshot; it never slows the desktop.
- On connecting, the phone gets a snapshot of the pane taken from the desktop's xterm.js (`@xterm/addon-serialize`), then live output.
- Output batches are numbered per session, and the desktop counts them as they arrive. A snapshot says which batch it ends with, so the phone continues with exactly the next one: nothing missing, nothing twice.
- `tailscale serve` runs in the foreground as a child process that Linux ends together with the app, so nothing stays published after the app is gone, not even after a crash. HTTPS port 8443, to leave the user's own 443 alone.
- Switched off again at every launch.
- **Size:** the phone shows the desktop's grid, with zoom and pan. While typing is unlocked, "Fit" gives the terminal the phone's rows and columns instead. The pane gets its size back when the phone releases it, typing locks, the phone opens another terminal or its connection ends in any way, or the user clicks "Restore" in the pane.
- A row of keys the phone keyboard lacks: Esc, Tab, Ctrl, arrows.
- The phone does not use xterm.js for input. It would answer programs' questions (cursor position, terminal type) a second time, and it does not follow the corrections phone keyboards make. A hidden text field is compared with what it held before, and the difference is sent as backspaces and text.

## Delivery

| Step | Result | Can stop here? |
|---|---|---|
| 1 (done) | Output to several receivers, snapshots. No network code | yes |
| 2 (done) | Server, pairing, view only | yes: watching a build from the phone |
| 3 (done) | Typing, key row, fit to phone; security audit | yes: the complete feature |
| 4 | Optional APK with notifications (builds on FR-22) | — |

## Consequences

- The app gains a network-facing part, its largest security surface so far, and must keep up with advisories for the HTTP stack.
- Without Tailscale the feature is unavailable. If that proves wrong for the author, option B can be added behind the same pairing, with an APK for certificate pinning.
- The computer must be awake with the app open.
- **Files (FR-30, 2026-12-29).** They travel over HTTP, not the WebSocket: the browser then saves a download itself and an upload shows its progress. HTTP requests do not know whether a connection is unlocked, so the WebSocket hands out a ticket per transfer (random, for that device, one minute, an upload only once; locking or hanging up takes unused ones back). Considered instead: files in WebSocket messages (would hold up the terminals and need the whole file in the phone's memory), and the cookie alone (would skip rule 7). Nothing is limited to project folders, as an unlocked terminal reaches everything anyway.

- `tailscale serve` needs the user's permission once: `sudo tailscale set --operator=$USER`.
