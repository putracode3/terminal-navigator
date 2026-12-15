// FR-19 (ADR-0015): keeps the backend's copy of the workspace layout current.
//
// Three triggers, all funnelled through `save_session`:
//  1. a debounced save after every layout change (the effect below),
//  2. a slow refresh while any pane exists — a `cd` raises no layout event, so
//     without it a crash would lose every directory change since the last
//     layout edit (the backend resolves each pane's live cwd at save time),
//  3. the backend's own CloseRequested flush (Rust side, not here).
//
// **Nothing is saved until `enable()` is called**, and `enable()` is called
// only once the launch decision (restore the saved layout, or FR-01's Home
// auto-open) has finished. Before that the workspace is empty, and saving it
// would overwrite the very layout we are about to restore (ADR-0015, "launch
// ordering rule").
import { saveSession, type SessionLayoutDto } from "$lib/api";
import { terminalStore } from "$lib/stores/terminal.svelte";

export const SAVE_DEBOUNCE_MS = 500;
export const REFRESH_INTERVAL_MS = 30_000;

let enabled = $state(false);
let stopEffects: (() => void) | undefined;
/** The last layout sent. `terminalStore.tabs` is replaced wholesale by
 *  unrelated updates (a pane finishing its spawn, a restored chip clearing),
 *  which re-runs the effect below without the layout having changed; comparing
 *  against this keeps those from costing a file write each. */
let lastSent: string | null = null;

function send(snapshot: SessionLayoutDto): void {
	lastSent = JSON.stringify(snapshot);
	saveSession(snapshot).catch((err) => console.error("saving the session layout failed:", err));
}

/** Starts autosaving. Idempotent. Call exactly once, after the launch
 *  decision — see the module comment. */
export function enableSessionAutosave(): void {
	if (enabled) return;
	enabled = true;
	stopEffects = $effect.root(() => {
		$effect(() => {
			// Reading the snapshot is what subscribes this effect to layout
			// changes; the timer is cancelled and restarted on every change.
			const snapshot = terminalStore.snapshot();
			const timer = setTimeout(() => {
				if (JSON.stringify(snapshot) !== lastSent) send(snapshot);
			}, SAVE_DEBOUNCE_MS);
			return () => clearTimeout(timer);
		});
		$effect(() => {
			const interval = setInterval(() => {
				// Always sent, even if identical here: the backend re-reads each
				// pane's live cwd on every save, which is the whole point.
				if (terminalStore.tabs.length > 0) send(terminalStore.snapshot());
			}, REFRESH_INTERVAL_MS);
			return () => clearInterval(interval);
		});
	});
}

export function isSessionAutosaveEnabled(): boolean {
	return enabled;
}

/** Test seam: stops the effects and returns to the pre-launch state. */
export function resetSessionAutosaveForTests(): void {
	stopEffects?.();
	stopEffects = undefined;
	enabled = false;
	lastSent = null;
}
