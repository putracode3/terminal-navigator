import { beforeEach, expect, it, vi } from "vitest";
import { createEvent, fireEvent, render, screen } from "@testing-library/svelte";
import TypingKeys from "./TypingKeys.svelte";

const send = vi.fn();
const modes = { bracketedPasteMode: false, applicationCursorKeysMode: false };
const field = () => screen.getByLabelText("Type into the terminal") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.input(field(), { target: { value } });

beforeEach(() => {
	send.mockClear();
	modes.bracketedPasteMode = false;
	modes.applicationCursorKeysMode = false;
	render(TypingKeys, { send, modes: () => modes });
});

it("sends what the phone keyboard types, and starts afresh after Enter", async () => {
	await type(" ls");
	await type(" ls\n");
	expect(send.mock.calls.flat()).toEqual(["ls", "\r"]);
	expect(field().value).toBe(" ");
	await type("");
	expect(send).toHaveBeenLastCalledWith("\x7f");
	expect(field().value).toBe(" ");
});

it("applies Ctrl to the next key only", async () => {
	const ctrl = screen.getByRole("button", { name: "Ctrl" });
	await fireEvent.click(ctrl);
	expect(ctrl).toHaveAttribute("aria-pressed", "true");
	await type(" c");
	expect(send).toHaveBeenLastCalledWith("\x03");
	expect(ctrl).toHaveAttribute("aria-pressed", "false");
	await type(" c");
	expect(send).toHaveBeenLastCalledWith("c");
});

it("has the keys a phone keyboard lacks", async () => {
	modes.applicationCursorKeysMode = true;
	for (const name of ["Esc", "Tab", "Up"]) await fireEvent.click(screen.getByRole("button", { name }));
	expect(send.mock.calls.flat()).toEqual(["\x1b", "\t", "\x1bOA"]);
});

it("does not correct a word the cursor has left", async () => {
	await type(" ls");
	await fireEvent.click(screen.getByRole("button", { name: "Left" }));
	expect(field().value).toBe(" ");
});

it("keeps the phone keyboard open while its keys are used", async () => {
	const press = createEvent.mouseDown(screen.getByRole("button", { name: "Esc" }));
	await fireEvent(screen.getByRole("button", { name: "Esc" }), press);
	expect(press.defaultPrevented).toBe(true);
});

it("takes keys and Ctrl from a real keyboard", async () => {
	await fireEvent.keyDown(field(), { key: "ArrowDown" });
	await fireEvent.keyDown(field(), { key: "c", ctrlKey: true });
	await fireEvent.keyDown(field(), { key: "x" });
	expect(send.mock.calls.flat()).toEqual(["\x1b[B", "\x03"]);
});

it("pastes as one block", async () => {
	modes.bracketedPasteMode = true;
	await fireEvent.paste(field(), { clipboardData: { getData: () => "a\nb" } });
	expect(send).toHaveBeenCalledExactlyOnceWith("\x1b[200~a\rb\x1b[201~");
});
