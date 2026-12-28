// FR-20 (find in terminal): the pure parts — how a result count reads, and
// which colours mark a match in a given terminal preset. The search itself is
// @xterm/addon-search, driven by TerminalPane.svelte.
import type { ITheme } from "@xterm/xterm";
import type { ISearchOptions } from "@xterm/addon-search";

/** The addon stops collecting matches here, so a total equal to this is a
 *  lower bound, not a count. */
export const FIND_HIGHLIGHT_LIMIT = 1000;

export interface FindResult {
	/** 0-based position from the top of the buffer; -1 when there is no
	 *  current match or it lies beyond the highlight limit. */
	index: number;
	count: number;
}

export function formatFindCount({ index, count }: FindResult): string {
	if (count === 0) return "No results";
	const total = count >= FIND_HIGHLIGHT_LIMIT ? `${count}+` : `${count}`;
	return index < 0 ? total : `${index + 1}/${total}`;
}

/** design.md §4.5b: matches are the preset's own background tinted 20% with
 *  its own yellow, so default text stays readable in all of them. The current
 *  match is xterm's selection plus an outline in the text colour. */
const MATCH_TINT = 0.2;

export function searchDecorations(theme: ITheme): NonNullable<ISearchOptions["decorations"]> {
	const { background, foreground, yellow } = theme as Required<ITheme>;
	return {
		matchBackground: mixHex(background, yellow, MATCH_TINT),
		activeMatchBorder: foreground,
		// Required by the addon's type; this app shows no overview ruler.
		matchOverviewRuler: yellow,
		activeMatchColorOverviewRuler: foreground,
	};
}

function mixHex(from: string, to: string, amount: number): string {
	const channel = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
	return (
		"#" +
		[1, 3, 5]
			.map((i) => Math.round(channel(from, i) + (channel(to, i) - channel(from, i)) * amount))
			.map((v) => v.toString(16).padStart(2, "0"))
			.join("")
	);
}
