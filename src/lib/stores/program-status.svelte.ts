// The status each terminal's programs report (FR-28, ADR-0021): kept per
// terminal, shown in the sidebar, and notified about when the user is
// elsewhere.
import type { Terminal } from "@xterm/xterm";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { errorMessage, runningCommands, setProgramStates, showNotification } from "$lib/api";
import { applyReport, mostUrgent, SUPPORTED, wantsAttention, type StatusRecord } from "$lib/program-status";
import { settingsStore } from "$lib/stores/settings.svelte";
import { sessionIdsOf, terminalStore, type TabState } from "$lib/stores/terminal.svelte";

/** A state that passes sooner is not worth interrupting anyone for. */
const SETTLE_MS = 1000;
/** Per terminal: a program can report as often as it likes. */
const NOTIFY_INTERVAL_MS = 10_000;
const GONE_CHECK_MS = 2000;

const VERB = { blocked: "needs you", done: "finished", error: "failed" };
const WAITING_FOR = {
	permission: "Waiting for your approval",
	question: "Waiting for your answer",
	auth: "Waiting for you to sign in",
};

const endsWithProgram = (record: StatusRecord) => record.state === "working" || record.state === "blocked";
const endsWhenSeen = (record: StatusRecord) => record.state === "done" || record.state === "error";

function tabOf(sessionId: string): TabState | undefined {
	return terminalStore.tabs.find((tab) => sessionIdsOf(tab).includes(sessionId));
}

interface Pending {
	/** What the user was, or is about to be, told. */
	about: string;
	timer: ReturnType<typeof setTimeout>;
}

class ProgramStatus {
	#records = $state.raw<Record<string, StatusRecord[]>>({});
	#pending = new Map<string, Pending>();
	#notifiedAt = new Map<string, number>();
	#goneCheck: ReturnType<typeof setInterval> | undefined;
	/** The states last passed to the backend. */
	#passedOn = "{}";

	/** The most urgent status in these terminals. */
	of(sessionIds: string[]): StatusRecord | undefined {
		return mostUrgent(sessionIds.flatMap((id) => mostUrgent(this.#records[id] ?? []) ?? []));
	}

	/** Listens to what the programs in `term` report. `reply` writes to them. */
	track(term: Terminal, sessionId: string, reply: (data: string) => void): void {
		term.parser.registerOscHandler(7501, (data) => {
			if (data.split(":")[0].trim() === "?") reply(SUPPORTED);
			else this.report(sessionId, data);
			return true;
		});
		// A shell with integration says when it shows a prompt again.
		term.parser.registerOscHandler(133, (data) => {
			if (/^A(;|$)/.test(data)) this.#keep(sessionId, (r) => !endsWithProgram(r));
			return false;
		});
		term.parser.registerEscHandler({ final: "c" }, () => {
			this.#keep(sessionId, () => false);
			return false;
		});
	}

	report(sessionId: string, data: string): void {
		this.#set(sessionId, applyReport(this.#records[sessionId] ?? [], data));
	}

	/** The user is looking at the active tab. */
	markSeen(): void {
		const tab = terminalStore.activeTab;
		for (const id of tab ? sessionIdsOf(tab) : []) this.#keep(id, (r) => !endsWhenSeen(r));
	}

	#keep(sessionId: string, test: (record: StatusRecord) => boolean): void {
		const records = this.#records[sessionId] ?? [];
		const kept = records.filter(test);
		if (kept.length < records.length) this.#set(sessionId, kept);
	}

	#set(sessionId: string, records: StatusRecord[]): void {
		const { [sessionId]: _, ...others } = this.#records;
		this.#records = records.length ? { ...others, [sessionId]: records } : others;
		this.#scheduleTelling(sessionId);
		this.#watchForGone();
		this.#passOn();
	}

	/** To the phone's page (FR-24): the states only, never a message. */
	#passOn(): void {
		const states = Object.fromEntries(Object.entries(this.#records).map(([id, records]) => [id, mostUrgent(records)!.state]));
		const passed = JSON.stringify(states);
		if (passed === this.#passedOn) return;
		this.#passedOn = passed;
		setProgramStates(states).catch((err) => console.error("passing on program states failed:", errorMessage(err)));
	}

	#scheduleTelling(sessionId: string): void {
		const record = mostUrgent(this.#records[sessionId] ?? []);
		// Not the message: a program may refine that while the state stays.
		const about = wantsAttention(record) ? `${record!.state} ${record!.id}` : "";
		const pending = this.#pending.get(sessionId);
		if (pending?.about === about) return;
		clearTimeout(pending?.timer);
		this.#pending.delete(sessionId);
		if (!about) return;
		const next = (this.#notifiedAt.get(sessionId) ?? -Infinity) + NOTIFY_INTERVAL_MS;
		const timer = setTimeout(
			() => this.#tell(sessionId).catch((err) => console.error("status notification failed:", errorMessage(err))),
			Math.max(SETTLE_MS, next - Date.now()),
		);
		this.#pending.set(sessionId, { about, timer });
	}

	async #tell(sessionId: string): Promise<void> {
		const tab = tabOf(sessionId);
		if (!tab) return;
		if (tab.id === terminalStore.activeTabId && (await getCurrentWindow().isFocused())) {
			this.#keep(sessionId, (r) => !endsWhenSeen(r));
			return;
		}
		const record = mostUrgent(this.#records[sessionId] ?? []);
		if (!record || !wantsAttention(record) || !settingsStore.notifyCommandFinished) return;
		this.#notifiedAt.set(sessionId, Date.now());
		// Without the program's message: Claude Code's holds the whole command,
		// and a notification can be on the lock screen.
		const title = `${record.app ?? "A program"} ${VERB[record.state as keyof typeof VERB]}`;
		await showNotification(sessionId, title, [tab.projectName, record.kind && WAITING_FOR[record.kind]].filter(Boolean).join(" · "));
	}

	/** A program that crashed or was killed cannot take its status back. */
	#watchForGone(): void {
		const waiting = Object.values(this.#records).some((records) => records.some(endsWithProgram));
		if (!waiting) {
			clearInterval(this.#goneCheck);
			this.#goneCheck = undefined;
		} else {
			this.#goneCheck ??= setInterval(() => this.#dropGone(), GONE_CHECK_MS);
		}
	}

	#dropGone(): void {
		for (const [sessionId, records] of Object.entries(this.#records)) {
			if (!tabOf(sessionId)) this.#keep(sessionId, () => false);
			else if (records.some(endsWithProgram)) {
				runningCommands([sessionId])
					.then((programs) => {
						// Not if it reported again meanwhile.
						if (programs.length === 0 && this.#records[sessionId] === records) this.#keep(sessionId, (r) => !endsWithProgram(r));
					})
					.catch((err) => console.error("could not check for running programs:", errorMessage(err)));
			}
		}
	}

	/** Test-only: this store outlives a test. */
	reset(): void {
		for (const { timer } of this.#pending.values()) clearTimeout(timer);
		clearInterval(this.#goneCheck);
		this.#goneCheck = undefined;
		this.#pending.clear();
		this.#notifiedAt.clear();
		this.#records = {};
		this.#passedOn = "{}";
	}
}

export const programStatus = new ProgramStatus();
