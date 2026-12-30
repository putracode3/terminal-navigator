// FR-31: choosing text in a terminal with a finger. A place is a number: the
// cells of the whole buffer counted from its first line, so that a line that
// was wrapped simply goes on.

import type { IBuffer } from "@xterm/xterm";

/** From `start` up to, not including, `end`. */
export interface Range {
	start: number;
	end: number;
}

/** What ends a word: a path or an address is one, the quotes around it are
 *  not part of it, nor are the frames programs draw. */
const SEPARATOR = /^[\s"'`()[\]{}<>|,;\u2500-\u259f]?$/u;

/** The word at `at`, across wrapped lines; `null` where there is none. */
export function wordAt(buffer: IBuffer, cols: number, at: number): Range | null {
	const isWord = (place: number) => {
		const cell = buffer.getLine(Math.floor(place / cols))?.getCell(place % cols);
		if (!cell) return false;
		// The second half of a wide character belongs to the first.
		if (cell.getWidth() === 0) return true;
		return !SEPARATOR.test(cell.getChars());
	};
	/** Whether the line that begins here goes on from the one before. */
	const goesOn = (place: number) => place % cols !== 0 || !!buffer.getLine(place / cols)?.isWrapped;
	if (!isWord(at)) return null;
	let [start, end] = [at, at + 1];
	while (start > 0 && goesOn(start) && isWord(start - 1)) start--;
	while (goesOn(end) && isWord(end)) end++;
	return { start, end };
}

/** `range` with one of its ends moved. Moved past the other end, it becomes
 *  the other one; something always stays chosen. */
export function moveEnd(range: Range, which: "start" | "end", to: number): { range: Range; which: "start" | "end" } {
	const fixed = which === "start" ? range.end : range.start;
	if (to === fixed) to += which === "start" ? -1 : 1;
	return to < fixed ? { range: { start: to, end: fixed }, which: "start" } : { range: { start: fixed, end: to }, which: "end" };
}

const LONG_PRESS_MS = 500;
/** A finger never rests quite still. */
const STILL = 10;

export interface Point {
	x: number;
	y: number;
}

/** A finger that rests on `element` chooses, and by moving on chooses more.
 *  Must be called before other listeners for touches are added to `element`:
 *  they do not hear of the movements that belong to choosing. */
export function followLongPress(
	element: HTMLElement,
	handler: { begin(at: Point): void; move(to: Point): void; end(): void },
): () => void {
	let from: Point | null = null;
	let held = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const start = (e: TouchEvent) => {
		clearTimeout(timer);
		if (held) end();
		if (e.touches.length !== 1) return;
		from = { x: e.touches[0].clientX, y: e.touches[0].clientY };
		timer = setTimeout(() => {
			held = true;
			handler.begin(from!);
		}, LONG_PRESS_MS);
	};
	const move = (e: TouchEvent) => {
		const to = { x: e.touches[0].clientX, y: e.touches[0].clientY };
		if (!held) {
			if (from && Math.hypot(to.x - from.x, to.y - from.y) > STILL) clearTimeout(timer);
			return;
		}
		// Neither the browser nor the terminal scrolls.
		if (e.cancelable) e.preventDefault();
		e.stopImmediatePropagation();
		handler.move(to);
	};
	const end = () => {
		clearTimeout(timer);
		if (held) handler.end();
		held = false;
	};
	/** Android's own menu would end the touch. */
	const menu = (e: Event) => e.preventDefault();

	element.addEventListener("touchstart", start, { passive: true });
	element.addEventListener("touchmove", move, { passive: false });
	element.addEventListener("touchend", end);
	element.addEventListener("touchcancel", end);
	element.addEventListener("contextmenu", menu);
	return () => {
		clearTimeout(timer);
		element.removeEventListener("touchstart", start);
		element.removeEventListener("touchmove", move);
		element.removeEventListener("touchend", end);
		element.removeEventListener("touchcancel", end);
		element.removeEventListener("contextmenu", menu);
	};
}
