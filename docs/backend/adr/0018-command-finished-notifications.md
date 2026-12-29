# ADR-0018: Notice finished commands by sampling the terminal's foreground process group, and notify over D-Bus

- **Status:** accepted
- **Date:** 2026-12-29
- **Drivers:** FR-22, NFR-1/NFR-7 (lightweight, fast), ADR-0003 (PTY ownership)

## Context

FR-22 needs two things this app did not have: knowing that a command in a pane has finished, and showing a desktop notification that leads back to that pane.

## Options considered

**Noticing the end of a command**

- **A: Sample the foreground process group.** The kernel records which process group owns a terminal (`tcgetpgrp`): the shell's own at a prompt, the command's while one runs. No shell configuration, works in every shell with job control. Gives no exit status, and timing is as coarse as the sampling.
- **B: Shell integration (OSC 133 marks),** as kitty and Ghostty do. Exact, with exit status, but needs code injected into the user's zsh/bash/fish startup, which this app has so far never touched.
- **C: Guess from output silence.** Wrong for quiet builds and chatty servers.

**Showing the notification**

- **D: `tauri-plugin-notification` / `notify-rust`.** A new dependency; the plugin has no click handling on desktop.
- **E: Call `org.freedesktop.Notifications` with `zbus`,** which is already in the tree through `tauri-plugin-opener`.

## Decision

**A and E.**

1. `pty_manager::finished_commands` samples all sessions once a second (a few syscalls per pane). A run starts when the foreground group is not the shell's and ends when it is again. Programs that follow each other with no prompt in between are one command. A stopped group (Ctrl+Z) has not finished. Under 10 seconds nothing is reported.
2. Only the process *name* is read (`/proc/<pid>/comm`), never the arguments, which can hold secrets and would show on a lock screen.
3. The backend emits `command-finished`; the frontend decides, because only it knows which tab is showing. A pane counts as seen when its tab is active and the window has focus.
4. **Click handling follows GNOME's rules.** Read in GNOME Shell 43's own source: a notification with a `default` action only reports the click, and a Wayland app may not raise itself in response; one without an action makes GNOME raise the app's window, but is reported only as "dismissed". So the action is declared only when the window already has focus. Otherwise a dismissal within one second of the window gaining focus counts as the click.

## Consequences

- "Finished" says nothing about success. Exit status would need option B.
- A program that ends by handing over to a background job is reported when the shell gets the terminal back.
- With several notifications waiting while the window is unfocused, clicking an older one raises the window but goes to the pane of the newest: GNOME dismisses them all at once.
- On desktops that do not raise the window for an action-less notification, clicking one sent while the window was unfocused only closes it.
- Linux only in practice: elsewhere there is no `/proc` and no session bus, and the feature stays silent.
