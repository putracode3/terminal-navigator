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

/** As on the desktop, or `stacked`: one below the other, for a phone held
 *  upright, where panes side by side would be too narrow to read. */
export function place(root: RemoteLayout, stacked: boolean): Placed[] {
	const all = { left: 0, top: 0, width: 100, height: 100 };
	if (stacked) {
		const panes = panesOf(root);
		return split({ direction: "column", sizes: panes.map(() => 1), children: panes }, all);
	}
	return split(root, all);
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
