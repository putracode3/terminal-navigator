import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const getGitBranch = vi.fn();
const getGitDirty = vi.fn();
vi.mock("$lib/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("$lib/api")>()),
	getGitBranch: (path: string) => getGitBranch(path),
	getGitDirty: (path: string) => getGitDirty(path),
}));

import { readBranches, refreshGitSoon } from "./project-git";
import { appStore } from "$lib/stores/app.svelte";
import { terminalStore, type LeafPane } from "$lib/stores/terminal.svelte";

const project = (id: string) => ({ type: "project" as const, id, name: id, path: `/${id}`, setupCommands: [], notes: "" });
const open = (id: string) => (terminalStore.openTab(id, id, `/${id}`).root as LeafPane).sessionId;

beforeEach(() => {
	vi.useFakeTimers();
	getGitBranch.mockReset().mockResolvedValue("main");
	getGitDirty.mockReset().mockResolvedValue(false);
	terminalStore.tabs = [];
	appStore.entries = [project("a"), project("b")];
	appStore.projectBranches = {};
	appStore.dirtyProjectIds = new Set();
});
afterEach(() => vi.useRealTimers());

describe("readBranches", () => {
	it("keeps the projects that have a branch and survives a failing lookup", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		getGitBranch.mockImplementation(async (path: string) => {
			if (path === "/x") throw new Error("ipc");
			return path === "/a" ? "main" : null;
		});
		expect(await readBranches([project("x"), project("a"), project("b")])).toEqual({ a: "main" });
		error.mockRestore();
	});
});

describe("refreshGitSoon", () => {
	it("reads only the project of that terminal, once for a burst", async () => {
		const session = open("a");
		getGitBranch.mockResolvedValue("feature");
		getGitDirty.mockResolvedValue(true);

		refreshGitSoon(session);
		refreshGitSoon(session);
		expect(getGitDirty).not.toHaveBeenCalled();
		await vi.runAllTimersAsync();

		expect(getGitDirty.mock.calls).toEqual([["/a"]]);
		expect(appStore.projectBranches).toEqual({ a: "feature" });
		expect([...appStore.dirtyProjectIds]).toEqual(["a"]);
	});

	it("removes the branch and the mark when they no longer apply, and leaves other projects alone", async () => {
		appStore.projectBranches = { a: "main", b: "main" };
		appStore.dirtyProjectIds = new Set(["a", "b"]);
		getGitBranch.mockResolvedValue(null);
		getGitDirty.mockResolvedValue(null);

		refreshGitSoon(open("a"));
		await vi.runAllTimersAsync();

		expect(appStore.projectBranches).toEqual({ b: "main" });
		expect([...appStore.dirtyProjectIds]).toEqual(["b"]);
	});

	it("does nothing for a terminal without a project or one that was closed meanwhile", async () => {
		refreshGitSoon("unknown");
		const session = open("a");
		refreshGitSoon(session);
		terminalStore.tabs = [];
		await vi.runAllTimersAsync();
		expect(getGitDirty).not.toHaveBeenCalled();
	});
});
