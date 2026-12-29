// Input on its way from an xterm.js terminal to the shells: the per-session
// write queue, and copying what the user types to a tab's other panes while
// synchronized input is on (FR-23).
import type { Terminal } from "@xterm/xterm";
import { writeTerminal } from "$lib/api";
import { refreshGitSoon } from "$lib/project-git";
import { getTerminalHandle } from "$lib/terminal-registry";

/** Serializes a write onto the session's write queue. The queue is shared by
 *  typed input, pastes and input copied from another pane, so none of them can
 *  overtake another, and it survives a pane remount (see `writeQueue` in
 *  terminal-registry.ts). */
export function queueWrite(sessionId: string, data: string): void {
	const handle = getTerminalHandle(sessionId);
	if (!handle) return;
	// Enter may start a command that changes the git status.
	if (data.includes("\r")) refreshGitSoon(sessionId);
	handle.writeQueue = handle.writeQueue
		.then(() => writeTerminal(sessionId, data))
		.catch((err) => console.error(`writeTerminal(${sessionId}) failed:`, err));
}

/** Sends typed input to its own pane and to `peers`. */
export function sendInput(sessionId: string, data: string, peers: string[]): void {
	queueWrite(sessionId, data);
	for (const peer of peers) {
		const modes = getTerminalHandle(peer)?.term.modes;
		const adapted = modes && adaptInput(data, modes);
		if (adapted) queueWrite(peer, adapted);
	}
}

type InputModes = Pick<Terminal["modes"], "bracketedPasteMode" | "applicationCursorKeysMode">;

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
// SGR, urxvt and X10 encodings.
const MOUSE_REPORT = /^\x1b\[(<\d+;\d+;\d+[Mm]|\d+;\d+;\d+M|M[\s\S]{3})$/;
const CURSOR_KEY = /^\x1b[[O]([ABCDHF])$/;

/** xterm encodes input for the program in the pane it was typed in. Another
 *  pane's program can be in other modes, so re-encode it for that one. */
export function adaptInput(data: string, modes: InputModes): string {
	if (MOUSE_REPORT.test(data)) return "";
	if (data.startsWith(PASTE_START) && data.endsWith(PASTE_END)) {
		return modes.bracketedPasteMode ? data : data.slice(PASTE_START.length, -PASTE_END.length);
	}
	const cursorKey = CURSOR_KEY.exec(data);
	if (cursorKey) return `\x1b${modes.applicationCursorKeysMode ? "O" : "["}${cursorKey[1]}`;
	return data;
}

/** The slice of xterm.js 6.0.0's private core this relies on. */
interface TypedInputCore {
	coreService?: { onUserInput?: (listener: () => void) => unknown };
}

/** `onData` also carries what the terminal itself answers to programs (cursor
 *  position, focus, device attributes). Copied to other panes, those replies
 *  would arrive there as garbage. The returned function, called from an
 *  `onData` listener, says whether this data was typed or pasted. xterm knows,
 *  but only tells internally; if that ever moves, nothing counts as typed, so
 *  nothing is copied (`terminal-input.test.ts` fails on that). */
export function trackTypedInput(term: Terminal): () => boolean {
	let typed = false;
	const service = (term as unknown as { _core?: TypedInputCore })._core?.coreService;
	if (typeof service?.onUserInput === "function") {
		// Fires synchronously, immediately before the matching onData.
		service.onUserInput(() => (typed = true));
	} else {
		console.warn("trackTypedInput: xterm internals not found; synchronized input will not work");
	}
	return () => {
		const was = typed;
		typed = false;
		return was;
	};
}
