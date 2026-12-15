import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const api = vi.hoisted(() => ({ saveSession: vi.fn() }));
vi.mock("$lib/api", () => api);

import {
	enableSessionAutosave,
	isSessionAutosaveEnabled,
	resetSessionAutosaveForTests,
	SAVE_DEBOUNCE_MS,
	REFRESH_INTERVAL_MS,
} from "./session.svelte";
import { terminalStore } from "$lib/stores/terminal.svelte";
import { flushSync } from "svelte";

beforeEach(() => {
	vi.useFakeTimers();
	api.saveSession.mockReset();
	api.saveSession.mockResolvedValue(undefined);
	terminalStore.tabs = [];
	terminalStore.activeTabId = null;
	resetSessionAutosaveForTests();
});

afterEach(() => {
	resetSessionAutosaveForTests();
	vi.useRealTimers();
});

describe("session autosave — the launch-ordering rule (ADR-0015)", () => {
	// The race this guards: before the launch decision the workspace is empty;
	// if an autosave fired then, it would overwrite the saved layout we are
	// about to restore with "no tabs".
	it("saves nothing — not even after the debounce and a full refresh interval — until enabled", async () => {
		terminalStore.openTab(null, "x", "/x");
		await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS * 2);
		expect(api.saveSession).not.toHaveBeenCalled();
		expect(isSessionAutosaveEnabled()).toBe(false);
	});

	it("starts saving once enabled", async () => {
		terminalStore.openTab(null, "x", "/x");
		enableSessionAutosave();
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
		expect(api.saveSession).toHaveBeenCalledTimes(1);
		expect(isSessionAutosaveEnabled()).toBe(true);
	});

	it("enabling twice does not double-subscribe", async () => {
		terminalStore.openTab(null, "x", "/x");
		enableSessionAutosave();
		enableSessionAutosave();
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
		expect(api.saveSession).toHaveBeenCalledTimes(1);
	});
});

describe("session autosave — debounce and refresh", () => {
	it("coalesces a burst of layout changes into one save carrying the final layout", async () => {
		enableSessionAutosave();
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
		api.saveSession.mockClear();

		const tab = terminalStore.openTab(null, "x", "/a");
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS / 2);
		terminalStore.splitPane(tab.id, (tab.root as { sessionId: string }).sessionId, "row", "/b");
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS / 2);
		expect(api.saveSession).not.toHaveBeenCalled(); // timer restarted by the second change
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

		expect(api.saveSession).toHaveBeenCalledTimes(1);
		const saved = api.saveSession.mock.calls[0][0];
		expect(saved.tabs[0].root.children).toHaveLength(2);
	});

	it("a pane merely finishing its spawn (status change) is not a layout change and does not trigger a save", async () => {
		const tab = terminalStore.openTab(null, "x", "/a");
		enableSessionAutosave();
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
		api.saveSession.mockClear();

		terminalStore.setPaneStatus((tab.root as { sessionId: string }).sessionId, "ready");
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 2);
		expect(api.saveSession).not.toHaveBeenCalled();
	});

	it("re-saves on the slow refresh while a pane exists (a `cd` raises no layout event), but not with an empty workspace", async () => {
		enableSessionAutosave();
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
		api.saveSession.mockClear();

		await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);
		expect(api.saveSession).not.toHaveBeenCalled(); // nothing open → nothing to refresh

		terminalStore.openTab(null, "x", "/a");
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
		api.saveSession.mockClear();
		await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);
		expect(api.saveSession).toHaveBeenCalled();
	});

	it("a failing save is logged, not thrown", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		api.saveSession.mockRejectedValue(new Error("disk full"));
		terminalStore.openTab(null, "x", "/a");
		enableSessionAutosave();
		flushSync();
		await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
		expect(errorSpy).toHaveBeenCalled();
		errorSpy.mockRestore();
	});
});
