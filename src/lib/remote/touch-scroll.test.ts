import { beforeEach, describe, expect, it } from "vitest";
import { TouchScroll } from "./touch-scroll";

// 100 lines of history above the screen, 10px per line; the screen itself is
// 50px taller than the space for it.
let line: number;
let top: number;
let scroll: TouchScroll;

beforeEach(() => {
	line = 100;
	top = 50;
	scroll = new TouchScroll({
		lineHeight: () => 10,
		scrollLines: (lines) => {
			const before = line;
			line = Math.max(0, Math.min(100, line + lines));
			return line - before;
		},
		scrollBox: (pixels) => {
			const before = top;
			top = Math.max(0, Math.min(50, top + pixels));
			return top - before;
		},
	});
});

describe("TouchScroll", () => {
	it("going back shows the top of the screen first, then history", () => {
		scroll.by(-30);
		expect([top, line]).toEqual([20, 100]);
		scroll.by(-50);
		expect([top, line]).toEqual([0, 97]);
	});

	it("coming forward goes through history first, then down the screen", () => {
		scroll.by(-80);
		scroll.by(60);
		expect([top, line]).toEqual([30, 100]);
	});

	it("adds up movements smaller than a line", () => {
		top = 0;
		for (let i = 0; i < 10; i++) scroll.by(-3);
		expect(line).toBe(97);
	});

	it("does not save up movement against the end", () => {
		scroll.by(1000);
		scroll.by(-10);
		expect(top).toBe(40);
	});

	it("reports when nothing moves any more", () => {
		expect(scroll.by(-20)).toBe(true);
		scroll.by(-5000);
		expect(scroll.by(-20)).toBe(false);
	});
});
