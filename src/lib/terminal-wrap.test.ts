import { describe, it, expect } from "vitest";
import { Terminal } from "@xterm/headless";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import { preserveSoftWrapOnErase } from "./terminal-wrap";

// Debugger session 2026-10-05 ("copied text gains a newline where it wrapped").
// @xterm/headless is the same xterm.js core as @xterm/xterm (pinned to the
// same 6.0.0), minus the DOM — so these tests drive the real parser and
// buffer, not a mock. The expected results are what Tilix (VTE 0.70) copies
// for the very same bytes, checked by replaying them in a live Tilix window.

const COLS = 100;

function newTerm(): Terminal {
	return new Terminal({ cols: COLS, rows: 24, allowProposedApi: true });
}

function write(term: Terminal, data: string): Promise<void> {
	return new Promise((resolve) => term.write(data, resolve));
}

/** What select-all + `getSelection()` copies: the same join rule as xterm's
 *  SelectionService — a row flagged `isWrapped` continues the row above it
 *  instead of starting a new line. */
function copiedText(term: Terminal): string {
	const buf = term.buffer.active;
	const out: string[] = [];
	for (let i = 0; i < buf.length; i++) {
		const line = buf.getLine(i)!;
		const text = line.translateToString(true);
		if (line.isWrapped && out.length) out[out.length - 1] += text;
		else out.push(text);
	}
	while (out.length && out[out.length - 1] === "") out.pop();
	return out.join("\n");
}

const FULL_ROW = "x".repeat(COLS);

// Captured verbatim from `zsh -f -i` in a 100-column PTY: ZLE prints the
// char that hits the right margin, forces the autowrap with a space, then
// returns to column 0 of the new row and erases it (`\r ESC[K`) before
// redrawing.
const ZSH_LONG_COMMAND =
	"% \x1b[K\x1b[?2004he\x08echo this is a deliberately long command line typed at the zsh prompt so that it wraps past the ri \r\x1b[Kg\rght edge of the terminal window\x1b[?2004l\r\r\n";
const ZSH_COMMAND_TEXT =
	"% echo this is a deliberately long command line typed at the zsh prompt so that it wraps past the right edge of the terminal window";

describe("preserveSoftWrapOnErase", () => {
	it("tests the same xterm core the app ships: @xterm/headless is installed at the exact @xterm/xterm version (else an upgrade could silently disable the fix while this suite stays green)", async () => {
		const shipped = (await import("@xterm/xterm/package.json")).version;
		const tested = (await import("@xterm/headless/package.json")).version;
		expect(tested).toBe(shipped);
	});

	it("control: stock xterm.js 6.0.0 splits a long zsh command line on copy (the upstream behaviour this works around — if this starts failing after an xterm upgrade, the workaround may be removable)", async () => {
		const term = newTerm();
		await write(term, ZSH_LONG_COMMAND);
		expect(copiedText(term)).not.toBe(ZSH_COMMAND_TEXT);
	});

	it("regression: a long command typed at the zsh prompt copies as one line, like Tilix", async () => {
		const term = newTerm();
		expect(preserveSoftWrapOnErase(term as unknown as XtermTerminal)).toBe(true);
		await write(term, ZSH_LONG_COMMAND);
		expect(copiedText(term)).toBe(ZSH_COMMAND_TEXT);
	});

	// The bug-class sweep: every erase that stock xterm.js lets clear the
	// cursor row's wrap flag, where VTE keeps it.
	it.each([
		["EL 0 at column 0 (CSI K)", "\x1b[K"],
		["EL 2, whole line (CSI 2 K)", "\x1b[2K"],
		["ED 0 at column 0 (CSI J)", "\x1b[J"],
		["DECSEL 0 at column 0 (CSI ? K)", "\x1b[?K"],
		["DECSEL 2 (CSI ? 2 K)", "\x1b[?2K"],
		["DECSED 0 at column 0 (CSI ? J)", "\x1b[?J"],
	])("keeps the wrap flag through %s", async (_name, erase) => {
		const term = newTerm();
		preserveSoftWrapOnErase(term as unknown as XtermTerminal);
		await write(term, `${FULL_ROW}A \r${erase}B\r\n`);
		expect(copiedText(term)).toBe(`${FULL_ROW}B`);
	});

	it("still erases the cells", async () => {
		const term = newTerm();
		preserveSoftWrapOnErase(term as unknown as XtermTerminal);
		await write(term, `${FULL_ROW}leftover\r\x1b[K`);
		expect(term.buffer.active.getLine(1)!.translateToString(true)).toBe("");
		expect(term.buffer.active.getLine(1)!.isWrapped).toBe(true);
	});

	it("does not join a row that was never wrapped", async () => {
		const term = newTerm();
		preserveSoftWrapOnErase(term as unknown as XtermTerminal);
		await write(term, "first\r\nsecond\r\x1b[Kthird\r\n");
		expect(copiedText(term)).toBe("first\nthird");
	});

	it("leaves ED 2 (clear screen) at stock behaviour", async () => {
		const term = newTerm();
		preserveSoftWrapOnErase(term as unknown as XtermTerminal);
		await write(term, `${FULL_ROW}A\x1b[2J`);
		expect(term.buffer.active.getLine(1)!.isWrapped).toBe(false);
	});

	it("is a no-op (returns false, does not throw) when xterm's internals are not where 6.0.0 keeps them", () => {
		expect(preserveSoftWrapOnErase({} as unknown as XtermTerminal)).toBe(false);
	});
});
