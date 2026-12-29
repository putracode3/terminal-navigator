// What a phone keyboard does, as a terminal expects it. xterm.js's own input is
// not used: phone keyboards correct and complete words, which it does not
// follow, and it would answer programs' questions a second time (the computer
// answers them already).

/** What the text field holds when nothing is typed. Not empty, because phone
 *  keyboards report Backspace only when there is something to delete. */
export const EMPTY = " ";

export const BACKSPACE = "\x7f";
/** Shorter than this, a word being typed is still there to be corrected. */
const MAX_LENGTH = 200;

/** Turns each change of the text field into the keys that have the same
 *  effect at the end of a command line. */
export class TypedText {
	private last = EMPTY;

	change(value: string): string {
		const before = [...this.last];
		const after = [...value];
		let same = 0;
		while (same < before.length && before[same] === after[same]) same++;
		this.last = value;
		return BACKSPACE.repeat(before.length - same) + after.slice(same).join("").replace(/\r?\n/g, "\r");
	}

	/** The field should go back to `EMPTY`, followed by `reset()`. */
	get done(): boolean {
		return !this.last.startsWith(EMPTY) || this.last.includes("\n") || this.last.length > MAX_LENGTH;
	}

	reset(): void {
		this.last = EMPTY;
	}
}

/** The character as typed with Ctrl; unchanged if there is no such code. */
export function controlCode(character: string): string {
	if (character === " ") return "\0";
	return /^[@-_a-z]$/.test(character) ? String.fromCharCode(character.charCodeAt(0) & 0x1f) : character;
}

const ARROWS: Record<string, string> = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D" };

/** `key` as in `KeyboardEvent.key`; `null` for keys that are typed as text. */
export function keyCode(key: string, ctrl: boolean, applicationCursor: boolean): string | null {
	if (key === "Escape") return "\x1b";
	if (key === "Tab") return "\t";
	const arrow = ARROWS[key];
	if (!arrow) return null;
	if (ctrl) return `\x1b[1;5${arrow}`;
	return (applicationCursor ? "\x1bO" : "\x1b[") + arrow;
}

export function pasted(text: string, bracketed: boolean): string {
	const lines = text.replace(/\r?\n/g, "\r");
	return bracketed ? `\x1b[200~${lines.replaceAll("\x1b", "")}\x1b[201~` : lines;
}
