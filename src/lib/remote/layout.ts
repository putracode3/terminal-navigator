// FR-29: how a tab's panes are placed on the phone.
import type { ProgramState } from "$lib/program-status";

export interface RemotePane {
	session: string;
	folder: string;
	/** What its program says it is doing (FR-28). */
	status?: ProgramState;
}

export type RemoteLayout = RemotePane | { direction: "row" | "column"; sizes: number[]; children: RemoteLayout[] };

export interface RemoteTab {
	id: string;
	name: string;
	/** The project it belongs to. */
	project?: string;
	root: RemoteLayout;
}

/** A pane and its place, in percent of the area for all of them. */
export interface Placed {
	pane: RemotePane;
	left: number;
	top: number;
	width: number;
	height: number;
}

export function panesOf(node: RemoteLayout): RemotePane[] {
	return "children" in node ? node.children.flatMap(panesOf) : [node];
}

/** Height of a stacked pane, in percent of the screen's: enough to read, and
 *  the next one shows that there is more below. */
export const STACKED = 60;

/** As on the desktop, or `stacked`: one below the other, for a phone held
 *  upright, where panes side by side would be too narrow to read. They keep
 *  this `height` however many there are, so the column is scrolled. */
export function place(root: RemoteLayout, stacked: boolean, height = STACKED): Placed[] {
	const panes = panesOf(root);
	if (stacked && panes.length > 1) return panes.map((pane, i) => ({ pane, left: 0, top: i * height, width: 100, height }));
	return split(root, { left: 0, top: 0, width: 100, height: 100 });
}

/** The panes of which at least half can be seen, with the column scrolled by
 *  this many percent of the screen's height. */
export function onScreen(placed: Placed[], scrolled: number): RemotePane[] {
	return placed
		.filter(({ top, height }) => Math.min(top + height, scrolled + 100) - Math.max(top, scrolled) >= height / 2)
		.map(({ pane }) => pane);
}

function split(node: RemoteLayout, area: Omit<Placed, "pane">): Placed[] {
	if (!("children" in node)) return [{ pane: node, ...area }];
	const total = node.sizes.reduce((sum, size) => sum + size, 0);
	let before = 0;
	return node.children.flatMap((child, i) => {
		const [start, share] = [before / total, node.sizes[i] / total];
		before += node.sizes[i];
		return split(
			child,
			node.direction === "row"
				? { ...area, left: area.left + area.width * start, width: area.width * share }
				: { ...area, top: area.top + area.height * start, height: area.height * share },
		);
	});
}

/** The name of one pane; the number tells apart those of the same folder. */
export function paneLabel(tab: RemoteTab, session: string): string {
	const panes = panesOf(tab.root);
	const index = panes.findIndex((pane) => pane.session === session);
	if (index < 0) return tab.name;
	return panes.length > 1 ? `${index + 1}. ${panes[index].folder}` : panes[index].folder;
}
