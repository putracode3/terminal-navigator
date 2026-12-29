// Asks before a terminal with a running program is closed (FR-27). The backend
// knows what is running; it also stops the window from closing and asks here,
// so that every way of closing it is covered.
import { listen } from "@tauri-apps/api/event";
import { answerClose, errorMessage, runningCommands } from "$lib/api";
import { focusActiveTerminal } from "$lib/focus-active-terminal";

interface Question {
	what: "terminal" | "app";
	/** Names of the running programs, one per terminal. */
	programs: string[];
	answer: (close: boolean) => unknown;
}

class CloseGuard {
	question = $state<Question | null>(null);
	#checking = false;

	/** Calls `close` if nothing runs in these terminals or the user agrees. */
	async closeTerminals(sessionIds: string[], close: () => unknown): Promise<void> {
		// A second keypress must not close the next pane by accident, and an
		// unanswered question must not be replaced.
		if (this.#checking || this.question) return;
		this.#checking = true;
		// Not being able to look must not make a terminal impossible to close.
		const programs = await runningCommands(sessionIds).catch((err) => {
			console.error("could not check for running programs:", errorMessage(err));
			return [] as string[];
		});
		this.#checking = false;
		if (programs.length === 0) await close();
		else this.question = { what: "terminal", programs, answer: (yes) => yes && close() };
	}

	async answer(close: boolean): Promise<void> {
		const question = this.question;
		this.question = null;
		await question?.answer(close);
		focusActiveTerminal();
	}

	/** Call once at startup. */
	async start(): Promise<void> {
		await listen<string[]>("close-blocked", ({ payload: programs }) => {
			this.question = { what: "app", programs, answer: answerClose };
		});
	}
}

export const closeGuard = new CloseGuard();
