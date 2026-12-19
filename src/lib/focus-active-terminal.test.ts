import { describe, it, expect, vi, beforeEach } from "vitest";
import { focusActiveTerminal } from "./focus-active-terminal";
import { terminalStore } from "$lib/stores/terminal.svelte";
import {
	registerTerminalHandle,
	__resetTerminalRegistryForTests,
	type TerminalHandle,
} from "$lib/terminal-registry";

function fakeHandle(focus = vi.fn()): TerminalHandle {
	return { term: { focus } } as unknown as TerminalHandle;
}

describe("focusActiveTerminal", () => {
	beforeEach(() => {
		__resetTerminalRegistryForTests();
		terminalStore.tabs = [];
		terminalStore.activeTabId = null;
		vi.restoreAllMocks();
	});

	it("focuses the xterm of the active tab's focused pane", () => {
		const { tab } = terminalStore.openOrSwitchToTab("p1", "alpha", "/code/alpha");
		const focus = vi.fn();
		registerTerminalHandle(tab.focusedPaneId, fakeHandle(focus));
		focusActiveTerminal();
		expect(focus).toHaveBeenCalledTimes(1);
	});

	it("waits for a freshly opened tab's terminal to register", () => {
		const frames: FrameRequestCallback[] = [];
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
		const { tab } = terminalStore.openOrSwitchToTab("p1", "alpha", "/code/alpha");
		focusActiveTerminal();
		const focus = vi.fn();
		registerTerminalHandle(tab.focusedPaneId, fakeHandle(focus));
		frames.shift()?.(0);
		expect(focus).toHaveBeenCalledTimes(1);
	});

	it("gives up quietly when no terminal ever appears", () => {
		const frames: FrameRequestCallback[] = [];
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
		focusActiveTerminal();
		while (frames.length) frames.shift()?.(0);
		expect(frames).toHaveLength(0);
	});
});
