// FR-24: terminals that have a phone's size instead of their pane's, while
// somebody is using them from the phone.
import { SvelteMap } from "svelte/reactivity";
import { getTerminalHandle } from "$lib/terminal-registry";

export interface GridSize {
	rows: number;
	cols: number;
}

const sizes = new SvelteMap<string, GridSize>();

export function phoneSize(session: string): GridSize | undefined {
	return sizes.get(session);
}

/** `null` gives the terminal back to its pane. */
export function setPhoneSize(session: string, size: GridSize | null): void {
	if (size) sizes.set(session, size);
	else if (!sizes.delete(session)) return;
	getTerminalHandle(session)?.reportResize();
}
