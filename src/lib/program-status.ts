// What programs report about themselves: the Program Status Protocol, OSC 7501
// revision 0.4 (https://www.superlogical.com/rex/docs/build/program-status).
// Everything in a report is untrusted (FR-28, ADR-0021).

export type ProgramState = "idle" | "working" | "done" | "blocked" | "error";
export type BlockedKind = "permission" | "question" | "auth";

export interface StatusRecord {
	/** "" is the program itself; "a/b" is a part of it. */
	id: string;
	state: ProgramState;
	kind?: BlockedKind;
	/** Percent. */
	progress?: number;
	app?: string;
	title?: string;
	msg?: string;
}

/** Most urgent first. */
const STATES: ProgramState[] = ["blocked", "error", "done", "working", "idle"];
const KINDS: BlockedKind[] = ["permission", "question", "auth"];

/** The answer to the question whether this terminal understands reports. */
export const SUPPORTED = "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";

const MAX_REPORT = 4096 - "\x1b]7501;\x1b\\".length;
const MAX_RECORDS = 256;
const MAX_ID = 128;
const PAIR = /^\s*([a-z]{1,16})\s*=\s*([A-Za-z0-9_.,+/=-]*)\s*$/;
const ID = /^[A-Za-z0-9_.+-]{1,32}(\/[A-Za-z0-9_.+-]{1,32}){0,7}$/;
const APP = /^[A-Za-z0-9_.+-]{1,32}$/;
const PROGRESS = /^(\d{1,2}|100)$/;

/** Text for people. Throws if the report has to be discarded. */
function decodeText(value: string, maxEncoded: number, maxDecoded: number): string {
	if (value.length > maxEncoded) throw new Error("too long");
	const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
	if (bytes.length > maxDecoded) throw new Error("too long");
	const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	if (/\p{Cc}/u.test(text)) throw new Error("control character");
	// Invisible characters could reorder or hide what is shown.
	return text.replace(/\p{Cf}/gu, "");
}

/** The records after one report, the most recently updated last. */
export function applyReport(records: StatusRecord[], report: string): StatusRecord[] {
	if (report.length > MAX_REPORT) return records;
	const pairs = new Map<string, string>();
	for (const pair of report.split(":")) {
		const match = PAIR.exec(pair);
		if (match) pairs.set(match[1], match[2]);
	}

	const id = pairs.get("id") ?? "";
	if (pairs.has("id") && (id.length > MAX_ID || !ID.test(id))) return records;
	const state = pairs.get("state");
	if (state === "clear") return id ? records.filter((r) => r.id !== id && !r.id.startsWith(`${id}/`)) : [];
	if (!STATES.includes(state as ProgramState)) return records;

	const record: StatusRecord = { id, state: state as ProgramState };
	try {
		const title = pairs.get("title");
		const msg = pairs.get("msg");
		if (title) record.title = decodeText(title, 256, 192);
		if (msg) record.msg = decodeText(msg, 2732, 2048);
	} catch {
		return records;
	}
	const app = pairs.get("app");
	if (app && APP.test(app)) record.app = app;
	const kind = pairs.get("kind") as BlockedKind;
	if (state === "blocked" && KINDS.includes(kind)) record.kind = kind;
	const progress = pairs.get("progress");
	if ((state === "working" || state === "blocked") && progress && PROGRESS.test(progress)) record.progress = Number(progress);

	return [...records.filter((r) => r.id !== id), record].slice(-MAX_RECORDS);
}

/** The record to show for all of them, naming its program. */
export function mostUrgent(records: StatusRecord[]): StatusRecord | undefined {
	const record = STATES.map((state) => records.findLast((r) => r.state === state)).find(Boolean);
	return record && { ...record, app: appOf(records, record) };
}

function appOf(records: StatusRecord[], record: StatusRecord): string | undefined {
	if (record.app || !record.id) return record.app;
	let id = record.id;
	while (id) {
		id = id.slice(0, Math.max(0, id.lastIndexOf("/")));
		const app = records.find((r) => r.id === id)?.app;
		if (app) return app;
	}
}

/** Whether it is a reason to look at the terminal. */
export function wantsAttention(status?: StatusRecord): boolean {
	return !!status && status.state !== "idle" && status.state !== "working";
}

export function statusText({ state, progress }: StatusRecord): string {
	if (state === "working") return progress === undefined ? "" : `${progress}%`;
	return { blocked: "needs you", done: "done", error: "failed", idle: "" }[state];
}
