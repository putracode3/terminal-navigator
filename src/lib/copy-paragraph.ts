// "Copy as paragraph": re-joins prose that a program (Claude Code, man, less,
// git log, markdown renderers…) already hard-wrapped to the pane width.
//
// Why a heuristic and not the normal copy path (debugger session 2026-12-15):
// those programs emit each wrapped row as its own terminal row, so xterm has
// no `isWrapped` flag to join on — plain `getSelection()` (and Tilix) copy
// them with a newline at every row end. The terminal can't tell a real Enter
// from a wrap, so this guesses; it's only ever behind its own shortcut/menu
// item, never the normal copy.
//
// Rules: strip the indent common to all lines; blank lines stay as paragraph
// breaks; a line starts a new line (isn't joined) when it opens a list item,
// heading, quote, table row, prompt or code fence, when it's indented deeper
// than the block (code) — unless it continues a list item — or when it's
// inside a ``` fence. Everything else is joined to the line above with a space.

const LIST_OR_BLOCK = /^(?:[-*+•●○▪]\s|\d+[.)]\s|#{1,6}\s|>\s?|\||[$#%]\s|```|~~~)/;

/** Lines that never take a wrapped continuation: headings, table rows, prompts. */
const STANDALONE = /^(?:#{1,6}\s|\||[$#%]\s)/;

const CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;

/** What goes between a row and its wrapped continuation: nothing for a word
 *  split at a hyphen (`foo-` + `bar` → `foo-bar`) or between CJK characters
 *  (no inter-word spaces there); a space otherwise. */
function separator(prev: string, next: string): string {
	if (/\p{L}-$/u.test(prev) && /^\p{Ll}/u.test(next)) return "";
	if (CJK.test(prev.slice(-1)) || CJK.test(next[0])) return "";
	return " ";
}

export function joinWrappedParagraphs(text: string): string {
	const lines = text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));

	const indents = lines.filter((l) => l !== "").map((l) => l.length - l.trimStart().length);
	const base = indents.length ? Math.min(...indents) : 0;

	const out: string[] = [];
	let inFence = false;
	let prevIsList = false;
	let prevStandalone = false;

	for (const raw of lines) {
		if (raw === "") {
			out.push("");
			prevIsList = false;
			prevStandalone = false;
			continue;
		}
		const line = raw.slice(base);
		const extraIndent = line.length - line.trimStart().length;
		const body = line.trimStart();

		if (body.startsWith("```") || body.startsWith("~~~")) {
			inFence = !inFence;
			out.push(line);
			prevIsList = false;
			prevStandalone = true;
			continue;
		}
		if (inFence) {
			out.push(line);
			continue;
		}

		const prev = out.length ? out[out.length - 1] : "";
		const isBlock = LIST_OR_BLOCK.test(body);
		const continuesList = prevIsList && extraIndent > 0 && !isBlock;
		const startsNewLine = prev === "" || prevStandalone || isBlock || (extraIndent > 0 && !continuesList);

		if (startsNewLine) {
			out.push(line);
			prevIsList = /^(?:[-*+•●○▪]\s|\d+[.)]\s)/.test(body);
			prevStandalone = STANDALONE.test(body);
		} else {
			out[out.length - 1] = prev + separator(prev, body) + body;
		}
	}
	return out.join("\n");
}
