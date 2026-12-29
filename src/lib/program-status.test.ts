import { describe, it, expect } from "vitest";
import { applyReport, mostUrgent, type StatusRecord } from "./program-status";

const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const run = (...reports: string[]) => reports.reduce<StatusRecord[]>((records, r) => applyReport(records, r), []);

describe("reports (OSC 7501, revision 0.4)", () => {
	it("reads what Claude Code sends", () => {
		const [record] = run(`state=blocked:app=claude-code:kind=permission:msg=${b64("approve Bash: ls")}`);
		expect(record).toEqual({ id: "", state: "blocked", app: "claude-code", kind: "permission", msg: "approve Bash: ls" });
	});

	it("replaces a record completely", () => {
		expect(run("state=working:app=a:progress=40", "state=working")).toEqual([{ id: "", state: "working" }]);
	});

	it("ignores a report without a state it knows, and malformed pairs and unknown keys", () => {
		expect(run("state=working", "state=sleeping", "app=x", "")).toEqual([{ id: "", state: "working" }]);
		expect(run("junk:=1:state=idle:color=red:app=b d")).toEqual([{ id: "", state: "idle" }]);
	});

	it("takes the last of a repeated key, and unpadded base64", () => {
		expect(run(`state=idle:state=done:msg=${b64("héllo").replace(/=+$/, "")}`)[0]).toMatchObject({ state: "done", msg: "héllo" });
	});

	it("reads progress and kind only where they mean something", () => {
		expect(run("state=working:progress=101")[0].progress).toBeUndefined();
		expect(run("state=working:progress=7:kind=auth")).toEqual([{ id: "", state: "working", progress: 7 }]);
		expect(run("state=done:progress=7")).toEqual([{ id: "", state: "done" }]);
	});

	it.each([
		["a control character", `state=done:msg=${b64("a\nb")}`],
		["broken base64", "state=done:msg=a"],
		["invalid UTF-8", `state=done:msg=${btoa("\xff\xfe")}`],
		["a long message", `state=done:msg=${b64("x".repeat(2049))}`],
		["a long title", `state=done:title=${b64("x".repeat(193))}`],
		["a bad id", "state=done:id=a//b"],
		["a deep id", "state=done:id=1/2/3/4/5/6/7/8/9"],
		["a long sequence", `state=done:${"x=1:".repeat(1100)}`],
	])("discards the whole report for %s", (_, report) => {
		expect(run("state=working", report)).toEqual([{ id: "", state: "working" }]);
	});

	it("removes invisible direction characters from what is shown", () => {
		expect(run(`state=done:msg=${b64("a\u202eb\u200bc")}`)[0].msg).toBe("abc");
	});

	it("clears a record with everything below it, or all", () => {
		const records = ["state=idle", "state=working:id=a", "state=working:id=a/b", "state=working:id=ab"];
		expect(run(...records, "state=clear:id=a").map((r) => r.id)).toEqual(["", "ab"]);
		expect(run(...records, "state=clear")).toEqual([]);
	});

	it("inherits the program from the nearest record above", () => {
		const records = run("state=idle:app=deploy", "state=working:id=a:app=worker", "state=blocked:id=a/b/c");
		expect(mostUrgent(records)).toMatchObject({ id: "a/b/c", app: "worker" });
	});

	it("keeps at most 256 records, dropping the one updated longest ago", () => {
		const records = run(...Array.from({ length: 257 }, (_, i) => `state=idle:id=r${i}`), "state=idle:id=r1");
		expect(records).toHaveLength(256);
		expect(records.some((r) => r.id === "r0")).toBe(false);
	});
});

it("needs you > failed > done > working > idle", () => {
	const states = ["idle", "working", "done", "error", "blocked"];
	for (let n = 1; n <= states.length; n++) {
		expect(mostUrgent(run(...states.slice(0, n).map((s, i) => `state=${s}:id=${i}`)))?.state).toBe(states[n - 1]);
	}
	expect(mostUrgent([])).toBeUndefined();
});
