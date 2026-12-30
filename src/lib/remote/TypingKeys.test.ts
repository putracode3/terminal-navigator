import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/svelte";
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

it("pastes what the terminal's own button read", () => {
	cleanup();
	const { component } = render(TypingKeys, { send, modes: () => modes });
	component.paste("a\nb");
	expect(send).toHaveBeenCalledExactlyOnceWith("a\rb");
});

describe("writing first (phone on its side)", () => {
	it("puts a paste into the field, to be looked at first", async () => {
		cleanup();
		const { component } = render(TypingKeys, { send, modes: () => modes, compose: true, draft: "ls " });
		component.paste("/tmp");
		expect(field().value).toBe(" ls /tmp");
		expect(send).not.toHaveBeenCalled();
	});

	const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
	const sent = () => send.mock.calls.flat();

	beforeEach(() => {
		cleanup();
		render(TypingKeys, { props: { send, modes: () => modes, compose: true, target: "2. api" } });
	});

	it("shows what is typed, and sends it with Enter or Send", async () => {
		expect(screen.getByText("Type for 2. api")).toBeInTheDocument();
		await type(" git status");
		expect(send).not.toHaveBeenCalled();
		expect(screen.queryByText("Type for 2. api")).toBeNull();
		await fireEvent.keyDown(field(), { key: "Enter" });
		expect(sent()).toEqual(["git status", "\r"]);
		expect(field().value).toBe(" ");
		send.mockClear();
		// With nothing written it is just Enter.
		await press("Send");
		expect(sent()).toEqual(["\r"]);
	});

	it("takes the line break of keyboards that report no Enter key", async () => {
		await type(" ls");
		await fireEvent.input(field(), { target: { value: " ls\n" }, inputType: "insertLineBreak" });
		expect(sent()).toEqual(["ls", "\r"]);
	});

	it("sends what is written before Tab and arrows, but not before Esc", async () => {
		await type(" cd sr");
		await press("Esc");
		expect(sent()).toEqual(["\x1b"]);
		expect(field().value).toBe(" cd sr");
		await press("Tab");
		expect(sent()).toEqual(["\x1b", "cd sr", "\t"]);
		expect(field().value).toBe(" ");
	});

	it("deletes in the terminal once the field is empty", async () => {
		await type(" a");
		await type(" ");
		expect(send).not.toHaveBeenCalled();
		await type("");
		expect(sent()).toEqual(["\x7f"]);
		expect(field().value).toBe(" ");
	});

	it("applies Ctrl without losing what is written", async () => {
		await type(" draft");
		await press("Ctrl");
		await type(" draftc");
		expect(sent()).toEqual(["\x03"]);
		expect(field().value).toBe(" draft");
	});

	it("sends several lines as one paste where the program can tell", async () => {
		modes.bracketedPasteMode = true;
		await type(" a\nb");
		await press("Send");
		expect(sent()).toEqual(["\x1b[200~a\rb\x1b[201~", "\r"]);
	});
});

it("keeps what is written while the phone is turned", async () => {
	cleanup();
	const { rerender } = render(TypingKeys, { props: { send, modes: () => modes, compose: true, target: "x" } });
	await type(" draft");
	await rerender({ compose: false });
	expect(field().value).toBe(" ");
	await rerender({ compose: true });
	expect(field().value).toBe(" draft");
	expect(send).not.toHaveBeenCalled();
});
