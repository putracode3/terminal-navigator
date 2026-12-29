import { describe, it, expect, vi, beforeEach } from "vitest";
import { Terminal } from "@xterm/headless";
import type { Terminal as XtermTerminal } from "@xterm/xterm";

const writeTerminalMock = vi.fn();
vi.mock("$lib/api", () => ({ writeTerminal: (...args: unknown[]) => writeTerminalMock(...args) }));
const refreshGitSoon = vi.hoisted(() => vi.fn());
vi.mock("$lib/project-git", () => ({ refreshGitSoon }));

import { adaptInput, queueWrite, sendInput, trackTypedInput } from "./terminal-input";
import { __resetTerminalRegistryForTests, registerTerminalHandle, type TerminalHandle } from "./terminal-registry";

const ESC = "\x1b";
const shell = { bracketedPasteMode: true, applicationCursorKeysMode: true };
const plain = { bracketedPasteMode: false, applicationCursorKeysMode: false };

function register(id: string, modes = shell) {
	registerTerminalHandle(id, { term: { modes }, writeQueue: Promise.resolve() } as unknown as TerminalHandle);
}
const written = () => writeTerminalMock.mock.calls;
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
	__resetTerminalRegistryForTests();
	writeTerminalMock.mockReset().mockResolvedValue(undefined);
});

// Against the real xterm core (see terminal-wrap.test.ts): fails if an upgrade
// moves the internals this relies on.
describe("trackTypedInput", () => {
	it("tells typed input from the terminal's own replies", async () => {
		const term = new Terminal({ allowProposedApi: true });
		const wasTyped = trackTypedInput(term as unknown as XtermTerminal);
		const seen: [string, boolean][] = [];
		term.onData((data) => seen.push([data, wasTyped()]));

		term.input("a");
		await new Promise<void>((resolve) => term.write(`${ESC}[6n${ESC}[c`, resolve));
		term.input("b");

		expect(seen).toEqual([
			["a", true],
			[`${ESC}[1;1R`, false],
			[`${ESC}[?1;2c`, false],
			["b", true],
		]);
	});

	it("treats nothing as typed when xterm's internals are not found", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(trackTypedInput({} as XtermTerminal)()).toBe(false);
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});
});

describe("queueWrite", () => {
	it("has the project's git status read again after Enter only", () => {
		register("a");
		refreshGitSoon.mockClear();
		queueWrite("a", "git commit");
		expect(refreshGitSoon).not.toHaveBeenCalled();
		queueWrite("a", "\r");
		expect(refreshGitSoon.mock.calls).toEqual([["a"]]);
	});
});

describe("adaptInput", () => {
	it("passes ordinary input through", () => {
		for (const data of ["ls\r", "\x03", "é", `${ESC}[3~`, ESC]) expect(adaptInput(data, plain)).toBe(data);
	});

	it("wraps a paste only for a program that asked for it", () => {
		expect(adaptInput(`${ESC}[200~a\rb${ESC}[201~`, shell)).toBe(`${ESC}[200~a\rb${ESC}[201~`);
		expect(adaptInput(`${ESC}[200~a\rb${ESC}[201~`, plain)).toBe("a\rb");
	});

	it("sends arrow, Home and End keys in the form the receiving program expects", () => {
		expect(adaptInput(`${ESC}OA`, plain)).toBe(`${ESC}[A`);
		expect(adaptInput(`${ESC}[H`, shell)).toBe(`${ESC}OH`);
		// With a modifier the form does not depend on the mode.
		expect(adaptInput(`${ESC}[1;5C`, shell)).toBe(`${ESC}[1;5C`);
	});

	it("drops mouse reports, whose coordinates mean nothing in another pane", () => {
		expect(adaptInput(`${ESC}[<0;10;5M`, shell)).toBe("");
		expect(adaptInput(`${ESC}[<0;10;5m`, shell)).toBe("");
		expect(adaptInput(`${ESC}[M !!`, shell)).toBe("");
	});
});

describe("sendInput", () => {
	it("writes to the pane itself and, adapted, to every other synced pane", async () => {
		register("a");
		register("b");
		register("c", plain);
		sendInput("a", `${ESC}OA`, ["b", "c"]);
		await settle();
		expect(written()).toEqual([
			["a", `${ESC}OA`],
			["b", `${ESC}OA`],
			["c", `${ESC}[A`],
		]);
	});

	it("keeps order per pane, and a pane that fails or is gone does not stop the others", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		register("a");
		register("b");
		writeTerminalMock.mockImplementation((id) => (id === "b" ? Promise.reject(new Error("gone")) : Promise.resolve()));
		sendInput("a", "1", ["b", "closed"]);
		sendInput("a", "2", ["b", "closed"]);
		await settle();
		expect(written().filter(([id]) => id === "a")).toEqual([["a", "1"], ["a", "2"]]);
		expect(written().filter(([id]) => id === "b")).toEqual([["b", "1"], ["b", "2"]]);
		expect(written()).toHaveLength(4);
		error.mockRestore();
	});

	it("does not write a dropped mouse report to other panes", async () => {
		register("a");
		register("b");
		sendInput("a", `${ESC}[<0;1;1M`, ["b"]);
		await settle();
		expect(written()).toEqual([["a", `${ESC}[<0;1;1M`]]);
	});
});

it("queueWrite waits for the pane's pending writes", async () => {
	let open!: () => void;
	registerTerminalHandle("a", {
		writeQueue: new Promise<void>((resolve) => (open = resolve)),
	} as unknown as TerminalHandle);
	queueWrite("a", "x");
	await settle();
	expect(written()).toEqual([]);
	open();
	await settle();
	expect(written()).toEqual([["a", "x"]]);
});
