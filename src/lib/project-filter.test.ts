import { describe, it, expect } from "vitest";
import { filterProjects } from "./project-filter";

const projects = [
	{ id: "a", name: "Alpha" },
	{ id: "b", name: "alphabet soup" },
	{ id: "c", name: "Beta" },
];
const sessions: Record<string, number> = { a: 1, c: 2 };
const sessionCount = (id: string) => sessions[id] ?? 0;

describe("filterProjects", () => {
	it("returns everything for an empty or whitespace-only query", () => {
		expect(filterProjects(projects, { query: "", activeOnly: false, sessionCount })).toHaveLength(3);
		expect(filterProjects(projects, { query: "   ", activeOnly: false, sessionCount })).toHaveLength(3);
	});

	it("matches case-insensitively on a trimmed query", () => {
		const r = filterProjects(projects, { query: "  ALPHA ", activeOnly: false, sessionCount });
		expect(r.map((p) => p.id)).toEqual(["a", "b"]);
	});

	it("keeps only projects with open sessions when activeOnly", () => {
		const r = filterProjects(projects, { query: "", activeOnly: true, sessionCount });
		expect(r.map((p) => p.id)).toEqual(["a", "c"]);
	});

	it("combines query and activeOnly", () => {
		const r = filterProjects(projects, { query: "alpha", activeOnly: true, sessionCount });
		expect(r.map((p) => p.id)).toEqual(["a"]);
	});
});
