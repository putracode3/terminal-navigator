// Moves keyboard focus into the active tab's focused terminal pane.
//
// Why a retry loop: choosing a project from the Title Bar search can create a
// brand-new tab whose xterm.js instance is registered only after Svelte mounts
// <TerminalPane>, a frame or two later. An already-open tab has its handle
// immediately, and `<TerminalPane>`'s own focus effect would NOT re-run for it
// (its `focused`/`active` props didn't change), so the call has to be explicit.
import { terminalStore } from "$lib/stores/terminal.svelte";
import { getTerminalHandle } from "$lib/terminal-registry";

const MAX_FRAMES = 20;

export function focusActiveTerminal(): void {
	let frames = 0;
	const attempt = () => {
		const tab = terminalStore.activeTab;
		const handle = tab ? getTerminalHandle(tab.focusedPaneId) : undefined;
		if (handle) {
			handle.term.focus();
			return;
		}
		if (++frames < MAX_FRAMES) requestAnimationFrame(attempt);
	};
	attempt();
}
