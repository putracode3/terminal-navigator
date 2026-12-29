// FR-24 (ADR-0019): gives the backend a pane's screen and recent output for a
// phone that has just started watching it. Only the desktop's xterm.js has them.
import { SerializeAddon } from "@xterm/addon-serialize";
import { getTerminalHandle } from "$lib/terminal-registry";

/** Lines of output above the screen that a phone gets. */
export const SNAPSHOT_SCROLLBACK = 1000;

export interface TerminalSnapshot {
	data: string;
	rows: number;
	cols: number;
	/** Output batches the snapshot contains. */
	seq: number;
}

export function takeSnapshot(sessionId: string): Promise<TerminalSnapshot | null> {
	const handle = getTerminalHandle(sessionId);
	if (!handle) return Promise.resolve(null);
	const { term, batches: seq } = handle;
	return new Promise((resolve) => {
		// Written text is parsed later. This callback runs right after everything
		// written so far and before anything written next, so it has to do the
		// work itself: by the time a promise continues, more may be parsed.
		term.write("", () => {
			const addon = new SerializeAddon();
			term.loadAddon(addon);
			const data = addon.serialize({ scrollback: SNAPSHOT_SCROLLBACK });
			addon.dispose();
			resolve({ data, rows: term.rows, cols: term.cols, seq });
		});
	});
}
