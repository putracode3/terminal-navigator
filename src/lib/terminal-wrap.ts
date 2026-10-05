// Keeping a soft-wrapped row joined to the row above it through an erase.
//
// Why this exists (debugger session 2026-10-05, "copied text gains a newline
// where it wrapped"): copying a long command typed at the zsh prompt pasted
// it split in two at the pane's right edge, while Tilix copied it as one
// line. Copy is plain `term.getSelection()`, which joins a row onto the one
// above only when the row is flagged `isWrapped`. zsh's line editor, after
// forcing the autowrap at the right margin, goes back to column 0 of the new
// row and erases it (`\r ESC[K`) before redrawing — and xterm.js 6.0.0
// clears the row's wrap flag on that erase (`InputHandler.eraseInLine`:
// `clearWrap = x === 0`). VTE (Tilix) never clears it on an erase. Replaying
// the same bytes in both showed the same split for EL 0 at column 0, EL 2,
// ED 0 at column 0 and the DECSEL/DECSED variants; EL/ED that start past
// column 0 already matched.
//
// The wrap flag isn't writable through the public API, so this reaches into
// xterm's internals (`_core._inputHandler`, `_core.buffer`): it wraps the
// two erase methods on this one instance — the parser's CSI J/K handlers
// call them through `this`, so the wrapper sees every erase — and puts the
// cursor row's flag back afterwards. If those internals ever move, it
// installs nothing and the terminal keeps stock behaviour (only the copy
// regresses); `terminal-wrap.test.ts` runs against the real xterm core and
// fails on that.

import type { Terminal } from "@xterm/xterm";

/** The slice of xterm.js 6.0.0's private core this relies on. */
interface ErasableCore {
	buffer: {
		ybase: number;
		y: number;
		lines: { get(index: number): { isWrapped: boolean } | undefined };
	};
	_inputHandler: {
		eraseInLine(params: { params: ArrayLike<number> }, respectProtect?: boolean): boolean;
		eraseInDisplay(params: { params: ArrayLike<number> }, respectProtect?: boolean): boolean;
	};
}

/** Installs the fix on `term`. Returns false (installing nothing) when the
 *  internals aren't where xterm.js 6.0.0 keeps them. */
export function preserveSoftWrapOnErase(term: Terminal): boolean {
	const core = (term as unknown as { _core?: ErasableCore })._core;
	const handler = core?._inputHandler;
	if (
		!core?.buffer?.lines ||
		typeof handler?.eraseInLine !== "function" ||
		typeof handler.eraseInDisplay !== "function"
	) {
		return false;
	}

	const cursorLine = () => core.buffer.lines.get(core.buffer.ybase + core.buffer.y);

	/** Runs `erase`, then restores the cursor row's wrap flag — provided the
	 *  cursor is still on that same row object (an erase that scrolls or trims
	 *  the buffer has moved on, and is left alone). */
	const keepingWrap = (erase: () => boolean): boolean => {
		const line = cursorLine();
		const wasWrapped = line?.isWrapped ?? false;
		const result = erase();
		if (wasWrapped && line && cursorLine() === line) line.isWrapped = true;
		return result;
	};

	const eraseInLine = handler.eraseInLine.bind(handler);
	handler.eraseInLine = (params, respectProtect) =>
		keepingWrap(() => eraseInLine(params, respectProtect));

	// Only ED 0 (cursor to end of screen): ED 1/2/3 wipe or scroll away the
	// rows above too, so there's no wrapped text left to keep joined.
	const eraseInDisplay = handler.eraseInDisplay.bind(handler);
	handler.eraseInDisplay = (params, respectProtect) =>
		(params.params[0] ?? 0) === 0
			? keepingWrap(() => eraseInDisplay(params, respectProtect))
			: eraseInDisplay(params, respectProtect);

	return true;
}
