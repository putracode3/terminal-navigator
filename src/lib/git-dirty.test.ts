import { describe, it, expect, vi, beforeEach } from "vitest";

const getGitDirtyMock = vi.fn();
vi.mock("$lib/api", () => ({ getGitDirty: (...a: unknown[]) => getGitDirtyMock(...a) }));

import { findDirtyProjects } from "./git-dirty";

beforeEach(() => getGitDirtyMock.mockReset());

describe("findDirtyProjects", () => {
	it("returns the ids whose probe says true, ignoring false and unknown", async () => {
		getGitDirtyMock.mockImplementation(async (path: string) => ({ "/a": true, "/b": false, "/c": null })[path]);
		const out = await findDirtyProjects([
			{ id: "a", path: "/a" },
			{ id: "b", path: "/b" },
			{ id: "c", path: "/c" },
		]);
		expect([...out]).toEqual(["a"]);
	});

	it("survives a probe that throws", async () => {
		const err = vi.spyOn(console, "error").mockImplementation(() => {});
		getGitDirtyMock.mockImplementation(async (path: string) => {
			if (path === "/x") throw new Error("ipc");
			return true;
		});
		const out = await findDirtyProjects([
			{ id: "x", path: "/x" },
			{ id: "y", path: "/y" },
		]);
		expect([...out]).toEqual(["y"]);
		err.mockRestore();
	});

	it("never runs more than 4 probes at once", async () => {
		let inFlight = 0;
		let peak = 0;
		getGitDirtyMock.mockImplementation(async () => {
			inFlight++;
			peak = Math.max(peak, inFlight);
			await new Promise((r) => setTimeout(r, 5));
			inFlight--;
			return false;
		});
		await findDirtyProjects(Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, path: `/p${i}` })));
		expect(peak).toBeLessThanOrEqual(4);
		expect(getGitDirtyMock).toHaveBeenCalledTimes(12);
	});

	it("handles an empty project list", async () => {
		expect((await findDirtyProjects([])).size).toBe(0);
	});
});
