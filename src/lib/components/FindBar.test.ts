import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent, screen } from "@testing-library/svelte";
import FindBar from "./FindBar.svelte";
import { settingsStore } from "$lib/stores/settings.svelte";
import { DEFAULT_KEYBINDINGS } from "$lib/keybindings";

function setup(props: Record<string, unknown> = {}) {
	const handlers = {
		onQuery: vi.fn(),
		onToggleCase: vi.fn(),
		onPrevious: vi.fn(),
		onNext: vi.fn(),
		onClose: vi.fn(),
		onFocus: vi.fn(),
	};
	render(FindBar, { query: "err", caseSensitive: false, result: { index: 0, count: 3 }, ...handlers, ...props });
	return { ...handlers, input: screen.getByRole("textbox", { name: "Find in terminal" }) as HTMLInputElement };
}

beforeEach(() => {
	settingsStore.keybindings = { ...DEFAULT_KEYBINDINGS };
});

describe("FindBar (FR-20)", () => {
	it("reports typed text", async () => {
		const { input, onQuery } = setup();
		await fireEvent.input(input, { target: { value: "error" } });
		expect(onQuery).toHaveBeenCalledWith("error");
	});

	it("Enter goes to the previous (older) match, Shift+Enter to the next", async () => {
		const { input, onPrevious, onNext } = setup();
		await fireEvent.keyDown(input, { key: "Enter" });
		expect(onPrevious).toHaveBeenCalledTimes(1);
		expect(onNext).not.toHaveBeenCalled();
		await fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
		expect(onNext).toHaveBeenCalledTimes(1);
		expect(onPrevious).toHaveBeenCalledTimes(1);
	});

	it("ignores the Enter that confirms an input-method composition", async () => {
		const { input, onPrevious } = setup();
		await fireEvent.keyDown(input, { key: "Enter", isComposing: true });
		expect(onPrevious).not.toHaveBeenCalled();
	});

	it("Escape closes from the field and from its buttons", async () => {
		const { input, onClose } = setup();
		await fireEvent.keyDown(input, { key: "Escape" });
		await fireEvent.keyDown(screen.getByRole("button", { name: "Match case" }), { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(2);
	});

	it("Enter on a focused button does not also step through matches", async () => {
		const { onPrevious } = setup();
		await fireEvent.keyDown(screen.getByRole("button", { name: "Match case" }), { key: "Enter" });
		expect(onPrevious).not.toHaveBeenCalled();
	});

	it("the find shortcut inside the bar reselects the query", async () => {
		const { input } = setup();
		input.setSelectionRange(1, 1);
		await fireEvent.keyDown(input, { code: "KeyF", key: "f", ctrlKey: true, altKey: true });
		expect(document.activeElement).toBe(input);
		expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
	});

	it("announces the count, and shows none for an empty query", () => {
		setup();
		expect(screen.getByRole("status").textContent).toBe("1/3");
	});

	it("shows no count and disables stepping while the query is empty", () => {
		setup({ query: "", result: null });
		expect(screen.getByRole("status").textContent).toBe("");
		expect((screen.getByRole("button", { name: "Previous match" }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: "Next match" }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("exposes match case as a toggle", async () => {
		const { onToggleCase } = setup({ caseSensitive: true });
		const toggle = screen.getByRole("button", { name: "Match case" });
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		await fireEvent.click(toggle);
		expect(onToggleCase).toHaveBeenCalledTimes(1);
	});

	it("focusing the bar focuses its pane", async () => {
		const { input, onFocus } = setup();
		await fireEvent.focusIn(input);
		expect(onFocus).toHaveBeenCalled();
	});
});
