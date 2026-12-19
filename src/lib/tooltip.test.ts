import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tooltip, resetTooltipForTests } from "./tooltip";

function trigger(text: string | undefined) {
	const btn = document.createElement("button");
	btn.textContent = "x";
	document.body.appendChild(btn);
	const action = tooltip(btn, text);
	return { btn, action };
}
/** jsdom, like a browser, only matches :focus-visible after keyboard use. */
function keyboardFocus(el: HTMLElement) {
	document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
	el.focus();
}
const bubble = () => document.querySelector<HTMLElement>('.tn-tooltip[data-open="true"]');

beforeEach(() => {
	vi.useFakeTimers();
	resetTooltipForTests();
	document.body.innerHTML = "";
});
afterEach(() => {
	vi.useRealTimers();
});

describe("tooltip action", () => {
	it("shows after the hover delay, not before", () => {
		const { btn } = trigger("Hello");
		btn.dispatchEvent(new MouseEvent("mouseenter"));
		vi.advanceTimersByTime(499);
		expect(bubble()).toBeNull();
		vi.advanceTimersByTime(2);
		expect(bubble()).toHaveTextContent("Hello");
		expect(bubble()).toHaveAttribute("role", "tooltip");
	});

	it("describes the trigger while open and removes that on hide", () => {
		const { btn } = trigger("Hello");
		keyboardFocus(btn);
		expect(btn.getAttribute("aria-describedby")).toBe(bubble()!.id);
		btn.blur();
		expect(btn.hasAttribute("aria-describedby")).toBe(false);
		expect(bubble()).toBeNull();
	});

	it("shows at once on keyboard focus, no delay", () => {
		const { btn } = trigger("Hello");
		keyboardFocus(btn);
		expect(bubble()).toHaveTextContent("Hello");
	});

	it("hides after a short grace when the pointer leaves, and not if it re-enters the bubble", () => {
		const { btn } = trigger("Hello");
		btn.dispatchEvent(new MouseEvent("mouseenter"));
		vi.advanceTimersByTime(600);
		btn.dispatchEvent(new MouseEvent("mouseleave"));
		bubble()!.dispatchEvent(new MouseEvent("mouseenter")); // hoverable (WCAG 1.4.13)
		vi.advanceTimersByTime(500);
		expect(bubble()).not.toBeNull();
		bubble()!.dispatchEvent(new MouseEvent("mouseleave"));
		expect(bubble()).toBeNull();
	});

	it("is dismissed by Escape and by pressing the trigger", () => {
		const { btn } = trigger("Hello");
		keyboardFocus(btn);
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		expect(bubble()).toBeNull();
		keyboardFocus(btn);
		btn.dispatchEvent(new Event("pointerdown"));
		expect(bubble()).toBeNull();
	});

	it("follows text updates while open and does nothing for empty text", () => {
		const { btn, action } = trigger("One");
		keyboardFocus(btn);
		action.update("Two");
		expect(bubble()).toHaveTextContent("Two");
		action.update(undefined);
		expect(bubble()).toBeNull();
		keyboardFocus(btn);
		expect(bubble()).toBeNull();
	});

	it("shows the next tooltip instantly once one has been open (warm)", () => {
		const a = trigger("A");
		const b = trigger("B");
		a.btn.dispatchEvent(new MouseEvent("mouseenter"));
		vi.advanceTimersByTime(600);
		a.btn.dispatchEvent(new MouseEvent("mouseleave"));
		vi.advanceTimersByTime(200);
		b.btn.dispatchEvent(new MouseEvent("mouseenter"));
		expect(bubble()).toHaveTextContent("B");
	});

	it("destroy removes listeners and any open bubble it owns", () => {
		const { btn, action } = trigger("Hello");
		keyboardFocus(btn);
		action.destroy();
		expect(bubble()).toBeNull();
		keyboardFocus(btn);
		expect(bubble()).toBeNull();
	});
});
