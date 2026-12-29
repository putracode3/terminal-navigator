import { describe, it, expect, vi, beforeEach } from "vitest";

const { listeners, isFocused, notifyMock, focusTerminal } = vi.hoisted(() => ({
	listeners: new Map<string, (event: { payload: unknown }) => unknown>(),
	isFocused: vi.fn(),
	notifyMock: vi.fn(),
	focusTerminal: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: async (name: string, handler: (event: { payload: unknown }) => unknown) => {
		listeners.set(name, handler);
		return () => listeners.delete(name);
	},
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ isFocused }) }));
vi.mock("$lib/api", async (original) => ({ ...(await original<object>()), showNotification: notifyMock }));
const refreshGitSoon = vi.hoisted(() => vi.fn());
vi.mock("$lib/project-git", () => ({ refreshGitSoon }));
vi.mock("$lib/focus-active-terminal", () => ({ focusActiveTerminal: focusTerminal }));

import { formatDuration, startCommandNotifications } from "./command-notify";
import { settingsStore } from "$lib/stores/settings.svelte";
import { terminalStore } from "$lib/stores/terminal.svelte";

let shown: string;
let hidden: string;

function finish(sessionId: string) {
	return listeners.get("command-finished")!({ payload: { sessionId, command: "cargo", seconds: 134 } });
}

beforeEach(async () => {
	listeners.clear();
	isFocused.mockReset().mockResolvedValue(true);
	notifyMock.mockReset().mockResolvedValue(undefined);
	focusTerminal.mockReset();
	settingsStore.notifyCommandFinished = true;
	terminalStore.tabs = [];
	hidden = terminalStore.openTab("p1", "api", "/w/api").focusedPaneId;
	shown = terminalStore.openTab("p2", "web", "/w/web").focusedPaneId;
	await startCommandNotifications();
});

describe("command-finished — FR-22", () => {
	it("notifies for a pane in a tab that is not showing, naming the command, project and duration", async () => {
		await finish(hidden);
		expect(notifyMock).toHaveBeenCalledWith(hidden, "cargo finished", "api · 2m 14s");
	});

	it("stays quiet for a pane the user can see", async () => {
		await finish(shown);
		expect(notifyMock).not.toHaveBeenCalled();
	});

	it("notifies for the showing tab too when the window does not have focus", async () => {
		isFocused.mockResolvedValue(false);
		await finish(shown);
		expect(notifyMock).toHaveBeenCalledOnce();
	});

	it("has the project's git status read again, also with notifications off", async () => {
		settingsStore.notifyCommandFinished = false;
		await finish(hidden);
		expect(refreshGitSoon).toHaveBeenCalledWith(hidden);
	});

	it("stays quiet when switched off, and for a pane that is already closed", async () => {
		isFocused.mockResolvedValue(false);
		await finish("closed-session");
		settingsStore.notifyCommandFinished = false;
		await finish(hidden);
		expect(notifyMock).not.toHaveBeenCalled();
	});
});

describe("notification-activated — FR-22", () => {
	it("switches to the pane the notification was about", () => {
		const target = terminalStore.tabs[0];
		const second = terminalStore.splitPane(target.id, hidden, "row", "/w/api");
		expect(terminalStore.tabs[0].focusedPaneId).toBe(second);

		listeners.get("notification-activated")!({ payload: hidden });

		expect(terminalStore.activeTabId).toBe(target.id);
		expect(terminalStore.tabs[0].focusedPaneId).toBe(hidden);
		expect(focusTerminal).toHaveBeenCalled();
	});

	it("ignores a pane that has been closed since", () => {
		const before = terminalStore.activeTabId;
		listeners.get("notification-activated")!({ payload: "closed-session" });
		expect(terminalStore.activeTabId).toBe(before);
	});
});

it("formatDuration keeps the two largest units", () => {
	expect([12, 60, 134, 3600, 7509].map(formatDuration)).toEqual(["12s", "1m 0s", "2m 14s", "1h 0m", "2h 5m"]);
});
