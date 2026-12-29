import { expect, it } from "vitest";
import { reveal } from "./reveal";

it("leaves the view alone while the cursor is in it", () => {
	expect(reveal(150, 10, 120, 100)).toBe(120);
});

it("moves as little as needed", () => {
	expect(reveal(300, 10, 120, 100)).toBe(210);
	expect(reveal(110, 10, 150, 100)).toBe(110);
});

it("goes back to the start when the cursor fits there, so the prompt is seen", () => {
	expect(reveal(20, 10, 150, 100, true)).toBe(0);
	expect(reveal(20, 10, 15, 100, true)).toBe(0);
	expect(reveal(300, 10, 120, 100, true)).toBe(210);
});
