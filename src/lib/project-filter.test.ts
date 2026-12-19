import { describe, it, expect } from "vitest";
import { filterProjects, splitMatches } from "./project-filter";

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

describe("filterProjects — invalid-path and dirty filters (v3.18)", () => {
	const base = { query: "", activeOnly: false, sessionCount };

	it("keeps only invalid projects when invalidOnly", () => {
		const r = filterProjects(projects, { ...base, invalidOnly: true, isInvalid: (id) => id === "b" });
		expect(r.map((p) => p.id)).toEqual(["b"]);
	});

	it("keeps only dirty projects when dirtyOnly", () => {
		const r = filterProjects(projects, { ...base, dirtyOnly: true, isDirty: (id) => id !== "a" });
		expect(r.map((p) => p.id)).toEqual(["b", "c"]);
	});

	it("an 'only' flag without its predicate matches nothing rather than everything", () => {
		expect(filterProjects(projects, { ...base, invalidOnly: true })).toEqual([]);
		expect(filterProjects(projects, { ...base, dirtyOnly: true })).toEqual([]);
	});

	it("combines every filter and the query with AND", () => {
		const r = filterProjects(projects, {
			query: "alpha",
			activeOnly: true,
			sessionCount,
			dirtyOnly: true,
			isDirty: (id) => id === "a",
		});
		expect(r.map((p) => p.id)).toEqual(["a"]);
	});
});

describe("splitMatches", () => {
	const joined = (name: string, q: string) =>
		splitMatches(name, q)
			.map((s) => s.text)
			.join("");

	it("returns one plain segment for an empty/whitespace query or no match", () => {
		expect(splitMatches("Alpha", "")).toEqual([{ text: "Alpha", match: false }]);
		expect(splitMatches("Alpha", "  ")).toEqual([{ text: "Alpha", match: false }]);
		expect(splitMatches("Alpha", "zzz")).toEqual([{ text: "Alpha", match: false }]);
	});

	it("marks a case-insensitive match while keeping the original casing", () => {
		expect(splitMatches("My Alpha App", "alpha")).toEqual([
			{ text: "My ", match: false },
			{ text: "Alpha", match: true },
			{ text: " App", match: false },
		]);
	});

	it("marks every non-overlapping occurrence", () => {
		expect(splitMatches("banana", "an")).toEqual([
			{ text: "b", match: false },
			{ text: "an", match: true },
			{ text: "an", match: true },
			{ text: "a", match: false },
		]);
	});

	it("handles a match at the start, the whole name, and a trimmed query", () => {
		expect(splitMatches("alpha", " alpha ")).toEqual([{ text: "alpha", match: true }]);
		expect(splitMatches("alphabet", "alpha")[0]).toEqual({ text: "alpha", match: true });
	});

	it("always concatenates back to the name, even when lowercasing changes length", () => {
		expect(joined("İstanbul", "i")).toBe("İstanbul");
		expect(joined("a.b*c", ".")).toBe("a.b*c");
	});
});
