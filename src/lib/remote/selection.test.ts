import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/headless";
import type { IBuffer } from "@xterm/xterm";
import { followLongPress, moveEnd, wordAt } from "./selection";

describe("wordAt", () => {
	/** What is chosen at `at` in a terminal of 10 columns. */
	async function word(text: string, at: number) {
		const term = new Terminal({ cols: 10, rows: 5, allowProposedApi: true });
		await new Promise<void>((done) => term.write(text, done));
		return wordAt(term.buffer.active as unknown as IBuffer, 10, at);
	}

	it("takes a path without the quotes around it", async () => {
		expect(await word(`a "/b/c.d"`, 5)).toEqual({ start: 3, end: 9 });
	});

	it("goes on over wrapped lines, but not into the next line", async () => {
		expect(await word("ab https://example.org", 12)).toEqual({ start: 3, end: 22 });
		expect(await word("abcdefghij\r\nklm", 9)).toEqual({ start: 0, end: 10 });
		expect(await word("abcdefghij\r\nklm", 11)).toEqual({ start: 10, end: 13 });
	});

	it("takes both halves of a wide character", async () => {
		expect(await word("漢字 a", 1)).toEqual({ start: 0, end: 4 });
	});

	it("finds nothing between words, on frames and below the text", async () => {
		for (const at of [1, 2, 30, 4999]) expect(await word("a │ b", at)).toBeNull();
	});
});

it("moves one end, and changes over to the other when passing it", () => {
	const range = { start: 5, end: 8 };
	expect(moveEnd(range, "end", 20)).toEqual({ range: { start: 5, end: 20 }, which: "end" });
	expect(moveEnd(range, "end", 2)).toEqual({ range: { start: 2, end: 5 }, which: "start" });
	expect(moveEnd(range, "start", 9)).toEqual({ range: { start: 8, end: 9 }, which: "end" });
	// Never nothing.
	expect(moveEnd(range, "start", 8).range).toEqual({ start: 7, end: 8 });
	expect(moveEnd(range, "end", 5).range).toEqual({ start: 5, end: 6 });
});

describe("followLongPress", () => {
	const handler = { begin: vi.fn(), move: vi.fn(), end: vi.fn() };
	const scrolled = vi.fn();
	let element: HTMLElement;
	let stop: () => void;

	const touch = (type: string, x = 0, y = 0) => {
		const event = new Event(type, { cancelable: true });
		element.dispatchEvent(Object.assign(event, { touches: type === "touchend" ? [] : [{ clientX: x, clientY: y }] }));
		return event;
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		element = document.createElement("div");
		stop = followLongPress(element, handler);
		element.addEventListener("touchmove", scrolled);
	});
	afterEach(() => {
		stop();
		vi.useRealTimers();
	});

	it("chooses after a rest, and then the finger no longer scrolls", () => {
		touch("touchstart", 5, 5);
		touch("touchmove", 8, 5);
		expect(scrolled).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(500);
		expect(handler.begin).toHaveBeenCalledExactlyOnceWith({ x: 5, y: 5 });
		expect(touch("touchmove", 50, 60).defaultPrevented).toBe(true);
		expect(handler.move).toHaveBeenCalledExactlyOnceWith({ x: 50, y: 60 });
		expect(scrolled).toHaveBeenCalledOnce();
		touch("touchend");
		expect(handler.end).toHaveBeenCalledOnce();
	});

	it("leaves tapping and scrolling alone", () => {
		touch("touchstart");
		touch("touchend");
		vi.advanceTimersByTime(1000);
		touch("touchstart");
		expect(touch("touchmove", 0, 30).defaultPrevented).toBe(false);
		vi.advanceTimersByTime(1000);
		expect(handler.begin).not.toHaveBeenCalled();
	});
});
