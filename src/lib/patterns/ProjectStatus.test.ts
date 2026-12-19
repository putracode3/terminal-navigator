import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/svelte";

const pathExistsMock = vi.fn();
const getGitDirtyMock = vi.fn();
vi.mock("$lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("$lib/api")>();
	return {
		...actual,
		pathExists: (...args: unknown[]) => pathExistsMock(...args),
		getGitDirty: (...args: unknown[]) => getGitDirtyMock(...args),
	};
});

import ProjectStatus from "./ProjectStatus.svelte";
import { appStore } from "$lib/stores/app.svelte";
import type { ProjectDto, SidebarEntryDto } from "$lib/api";

const flush = () => new Promise((r) => setTimeout(r, 10));

function entry(overrides: Partial<ProjectDto>): SidebarEntryDto {
	return { type: "project", id: "a", name: "demo", path: "/tmp/demo", setupCommands: [], notes: "", ...overrides };
}

beforeEach(() => {
	pathExistsMock.mockReset();
	pathExistsMock.mockResolvedValue(true);
	getGitDirtyMock.mockReset();
	getGitDirtyMock.mockResolvedValue(false);
	appStore.clearFilters();
	appStore.invalidProjectIds = new Set();
	appStore.dirtyProjectIds = new Set();
	appStore.dirtyChecking = false;
	appStore.entries = [];
});

// ProjectStatus is mounted by the page shell, outside Sidebar, so the Title
// Bar's menu and count keep working while the Sidebar is unmounted (hidden).
describe("ProjectStatus (v3.18)", () => {
	it("computes invalid and dirty ids with no Sidebar rendered", async () => {
		pathExistsMock.mockImplementation(async (path: string) => path !== "/gone");
		getGitDirtyMock.mockImplementation(async (path: string) => path === "/dirty");
		appStore.entries = [entry({ id: "a", name: "gone", path: "/gone" }), entry({ id: "b", name: "dirty", path: "/dirty" })];
		appStore.sidebarFilters.dirty = true;

		render(ProjectStatus);
		await flush();

		expect([...appStore.invalidProjectIds]).toEqual(["a"]);
		expect([...appStore.dirtyProjectIds]).toEqual(["b"]);
		expect(appStore.dirtyChecking).toBe(false);
	});

	it("does not probe git at all while the filter is off", async () => {
		appStore.entries = [entry({ id: "a", path: "/a" })];
		render(ProjectStatus);
		await flush();
		expect(getGitDirtyMock).not.toHaveBeenCalled();
	});

	it("turning the filter off clears the checking flag and ignores a pass still in flight", async () => {
		let release!: (v: boolean) => void;
		getGitDirtyMock.mockImplementation(() => new Promise<boolean>((r) => (release = r)));
		appStore.entries = [entry({ id: "a", name: "a", path: "/a" })];
		appStore.sidebarFilters.dirty = true;
		render(ProjectStatus);
		await flush();
		expect(appStore.dirtyChecking).toBe(true);

		appStore.sidebarFilters.dirty = false;
		await flush();
		expect(appStore.dirtyChecking).toBe(false);
		release(true); // late result from the abandoned pass
		await flush();
		expect([...appStore.dirtyProjectIds]).toEqual([]);
	});

	it("switching the filter on drops the previous pass's ids until the new pass lands (m3)", async () => {
		appStore.entries = [entry({ id: "a", path: "/a" })];
		appStore.dirtyProjectIds = new Set(["a"]); // left over from an earlier session of the filter
		let release!: (v: boolean) => void;
		getGitDirtyMock.mockImplementation(() => new Promise<boolean>((r) => (release = r)));

		render(ProjectStatus);
		appStore.sidebarFilters.dirty = true;
		await flush();
		expect([...appStore.dirtyProjectIds]).toEqual([]); // not shown as current
		expect(appStore.dirtyChecking).toBe(true);

		release(false);
		await flush();
		expect(appStore.dirtyChecking).toBe(false);
	});

	it("a refresh request while the filter is on re-runs the pass but keeps the old ids meanwhile", async () => {
		appStore.entries = [entry({ id: "a", path: "/a" })];
		getGitDirtyMock.mockResolvedValue(true);
		appStore.sidebarFilters.dirty = true;
		render(ProjectStatus);
		await flush();
		expect([...appStore.dirtyProjectIds]).toEqual(["a"]);

		let release!: (v: boolean) => void;
		getGitDirtyMock.mockImplementation(() => new Promise<boolean>((r) => (release = r)));
		appStore.refreshDirty();
		await flush();
		expect([...appStore.dirtyProjectIds]).toEqual(["a"]); // no flicker
		expect(appStore.dirtyChecking).toBe(true);

		release(false);
		await flush();
		expect([...appStore.dirtyProjectIds]).toEqual([]);
	});
});
