import { describe, expect, it } from "vitest";
import { EMPTY, TypedText, controlCode, keyCode, pasted } from "./typed-text";

describe("TypedText", () => {
	it("sends what was added", () => {
		const typed = new TypedText();
		expect(typed.change(EMPTY + "l")).toBe("l");
		expect(typed.change(EMPTY + "ls")).toBe("s");
	});

	it("sends a backspace per removed character, also when nothing had been typed", () => {
		const typed = new TypedText();
		typed.change(EMPTY + "a😀");
		expect(typed.change(EMPTY + "a")).toBe("\x7f");
		expect(typed.change(EMPTY)).toBe("\x7f");
		expect(typed.change("")).toBe("\x7f");
	});

	it("follows the keyboard correcting a word", () => {
		const typed = new TypedText();
		typed.change(EMPTY + "git comit");
		expect(typed.change(EMPTY + "git commit ")).toBe("\x7f\x7fmit ");
	});

	it("does not split a character that shares its first half with another", () => {
		const typed = new TypedText();
		typed.change(EMPTY + "😀");
		expect(typed.change(EMPTY + "😁")).toBe("\x7f😁");
	});

	it("sends Enter as a terminal expects it", () => {
		expect(new TypedText().change(EMPTY + "ls\n")).toBe("ls\r");
	});

	it("says when the field should be emptied", () => {
		const typed = new TypedText();
		typed.change(EMPTY + "ls");
		expect(typed.done).toBe(false);
		typed.change(EMPTY + "ls\n");
		expect(typed.done).toBe(true);
		typed.reset();
		expect(typed.done).toBe(false);
		typed.change("");
		expect(typed.done).toBe(true);
	});
});

it("turns a character into its Ctrl code", () => {
	expect(controlCode("c")).toBe("\x03");
	expect(controlCode("C")).toBe("\x03");
	expect(controlCode("[")).toBe("\x1b");
	expect(controlCode(" ")).toBe("\0");
	expect(controlCode("é")).toBe("é");
	expect(controlCode("1")).toBe("1");
});

it("knows the keys phone keyboards lack", () => {
	expect(keyCode("Escape", false, false)).toBe("\x1b");
	expect(keyCode("Tab", false, false)).toBe("\t");
	expect(keyCode("ArrowUp", false, false)).toBe("\x1b[A");
	expect(keyCode("ArrowUp", false, true)).toBe("\x1bOA");
	expect(keyCode("ArrowLeft", true, true)).toBe("\x1b[1;5D");
	expect(keyCode("a", false, false)).toBeNull();
});

it("pastes several lines as one block where the program supports it", () => {
	expect(pasted("a\r\nb\n", false)).toBe("a\rb\r");
	expect(pasted("a\nb", true)).toBe("\x1b[200~a\rb\x1b[201~");
	// The text must not be able to end the block itself.
	expect(pasted("a\x1b[201~rm\n", true)).toBe("\x1b[200~a[201~rm\r\x1b[201~");
});
