# ADR-0021: Programs report their own status (OSC 7501)

- Status: accepted · 2026-12-29 · Governs FR-28

## Context
Coding agents work for minutes and then wait for the user. FR-22 only notices a program that ends, and an agent does not end. The app has to know that a program waits, without guessing from its output.

## Options
1. **Program Status Protocol, OSC 7501** (revision 0.4). A program says idle, working, done, blocked or error, and why it is blocked. Claude Code sends it from 2.1.295 on without any setting, if the terminal answers its question.
2. Bell or OSC 9/777 notifications. Older and wider spread, but an event without a state: nothing says when the waiting is over. Claude Code sends them to an unknown terminal only after a setting is changed.
3. Hooks in each agent's configuration. Something to set up per agent, and changes files that are not ours.

## Decision
Option 1, handled in the frontend, where xterm.js already parses the output. The backend only passes the states on to the phone's page.

## Rules
- A report is untrusted. Limits, control characters and invisible characters are handled as the specification says (`program-status.ts`). The only answer ever written back is the fixed support string.
- **A desktop notification never shows the program's message.** Claude Code's holds the whole command it asks about, and a notification can be on the lock screen. The message is only in the sidebar's tooltip, and is not sent to the phone.
- A notification comes after the state has lasted 1 second, and at most every 10 seconds per terminal.
- "done" and "error" end when the user looks at the terminal. "working" and "blocked" end when no program runs there any more (asked every 2 seconds, only while there is such a status), at a shell prompt marked with OSC 133, or on a full reset.

## Consequences
- Claude Code no longer puts its status sign in the window title, since the terminal shows the status.
- A program started with `exec` replaces the shell and looks like an idle prompt, so its "working" and "blocked" are dropped after 2 seconds.
- Over SSH, a status left by a program that crashed stays until the remote shell marks its prompt or the connection ends.
- The protocol is a draft. Unknown keys and states are ignored, as it requires.
