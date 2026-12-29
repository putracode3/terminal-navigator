import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Terminal } from "@xterm/xterm";

const { isFocused, showNotification, runningCommands, setProgramStates } = vi.hoisted(() => ({
	setProgramStates: vi.fn(),
	isFocused: vi.fn(),
	showNotification: vi.fn(),
	runningCommands: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ isFocused }) }));
vi.mock("$lib/api", async (original) => ({ ...(await original<object>()), showNotification, runningCommands, setProgramStates }));

import { programStatus } from "./program-status.svelte";
import { settingsStore } from "./settings.svelte";
import { terminalStore } from "./terminal.svelte";

let shown: string;
let hidden: string;
const state = (id: string) => programStatus.of([id])?.state;

beforeEach(() => {
	vi.useFakeTimers();
	isFocused.mockReset().mockResolvedValue(true);
	showNotification.mockReset().mockResolvedValue(undefined);
	runningCommands.mockReset().mockResolvedValue(["claude"]);
	setProgramStates.mockReset().mockResolvedValue(undefined);
	settingsStore.notifyCommandFinished = true;
	terminalStore.tabs = [];
	programStatus.reset();
	hidden = terminalStore.openTab("p1", "api", "/w/api").focusedPaneId;
	shown = terminalStore.openTab("p2", "web", "/w/web").focusedPaneId;
});
afterEach(() => vi.useRealTimers());

describe("in the terminal", () => {
	const write = (term: Terminal, data: string) => new Promise<void>((done) => term.write(data, done));

	it("answers the question Claude Code asks, in order with other answers", async () => {
		vi.useRealTimers();
		const term = new Terminal({ allowProposedApi: true });
		const sent: string[] = [];
		term.onData((data) => sent.push(data));
		programStatus.track(term, hidden, (data) => sent.push(data));
		await write(term, "\x1b[c\x1b]7501;?\x07\x1b[c");
		expect(sent).toHaveLength(3);
		expect(sent[1]).toBe("\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\");
	});

	it("follows reports, a new shell prompt and a full reset", async () => {
		vi.useRealTimers();
		const term = new Terminal({ allowProposedApi: true });
		const reply = vi.fn();
		programStatus.track(term, hidden, reply);
		await write(term, "\x1b]7501;state=working\x1b\\");
		expect(state(hidden)).toBe("working");
		await write(term, "\x1b]133;A\x07");
		expect(state(hidden)).toBeUndefined();
		await write(term, "\x1b]7501;state=done\x1b\\\x1b]133;A\x07");
		expect(state(hidden)).toBe("done");
		await write(term, "\x1bc");
		expect(state(hidden)).toBeUndefined();
		expect(reply).not.toHaveBeenCalled();
	});
});

describe("telling the user", () => {
	it("notifies once about a program that needs them, without its message", async () => {
		programStatus.report(hidden, "state=blocked:app=claude-code:msg=c2VjcmV0");
		programStatus.report(hidden, "state=blocked:app=claude-code:kind=permission:msg=c2VjcmV0");
		await vi.advanceTimersByTimeAsync(5000);
		expect(showNotification.mock.calls).toEqual([[hidden, "claude-code needs you", "api · Waiting for your approval"]]);
	});

	it("says when it finished or failed", async () => {
		programStatus.report(hidden, "state=done:app=claude-code");
		await vi.advanceTimersByTimeAsync(1000);
		expect(showNotification).toHaveBeenLastCalledWith(hidden, "claude-code finished", "api");
		programStatus.report(hidden, "state=error");
		await vi.advanceTimersByTimeAsync(10_000);
		expect(showNotification).toHaveBeenLastCalledWith(hidden, "A program failed", "api");
	});

	it("stays quiet about a state that passes at once, a pane in view, and when switched off", async () => {
		programStatus.report(hidden, "state=blocked");
		await vi.advanceTimersByTimeAsync(500);
		programStatus.report(hidden, "state=working");
		programStatus.report(shown, "state=blocked");
		await vi.advanceTimersByTimeAsync(5000);
		settingsStore.notifyCommandFinished = false;
		programStatus.report(hidden, "state=blocked");
		await vi.advanceTimersByTimeAsync(5000);
		expect(showNotification).not.toHaveBeenCalled();
		expect(state(hidden)).toBe("blocked");
	});

	it("notifies at most every 10 seconds per terminal", async () => {
		for (let i = 0; i < 24; i++) {
			programStatus.report(hidden, i % 2 ? "state=done" : "state=blocked");
			await vi.advanceTimersByTimeAsync(1100);
		}
		expect(showNotification.mock.calls.length).toBeLessThanOrEqual(3);
	});
});

describe("how long a status is shown", () => {
	it("done and failed go when the user has seen the terminal; waiting stays", async () => {
		programStatus.report(shown, "state=done");
		await vi.advanceTimersByTimeAsync(1000);
		expect(state(shown)).toBeUndefined();
		programStatus.report(shown, "state=blocked");
		await vi.advanceTimersByTimeAsync(1000);
		expect(state(shown)).toBe("blocked");

		programStatus.report(hidden, "state=done");
		await vi.advanceTimersByTimeAsync(1000);
		expect(state(hidden)).toBe("done");
		terminalStore.setActiveTab(terminalStore.tabs[0].id);
		programStatus.markSeen();
		expect(state(hidden)).toBeUndefined();
	});

	it("working and waiting go when the program is gone, done stays", async () => {
		programStatus.report(hidden, "state=working");
		await vi.advanceTimersByTimeAsync(4000);
		expect(state(hidden)).toBe("working");
		runningCommands.mockResolvedValue([]);
		await vi.advanceTimersByTimeAsync(2000);
		expect(state(hidden)).toBeUndefined();

		runningCommands.mockClear();
		programStatus.report(hidden, "state=done");
		await vi.advanceTimersByTimeAsync(10_000);
		expect(state(hidden)).toBe("done");
		expect(runningCommands).not.toHaveBeenCalled();
	});
});

it("passes only the states on for the phone, and only when they change", () => {
	programStatus.report(hidden, "state=working:msg=c2VjcmV0");
	programStatus.report(hidden, "state=working:progress=5");
	programStatus.report(shown, "state=blocked:kind=auth");
	programStatus.report(hidden, "state=clear");
	expect(setProgramStates.mock.calls).toEqual([
		[{ [hidden]: "working" }],
		[{ [hidden]: "working", [shown]: "blocked" }],
		[{ [shown]: "blocked" }],
	]);
});
