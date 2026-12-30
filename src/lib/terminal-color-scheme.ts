// Tells programs whether the terminal is dark or light, and when that
// changes (modes 2031 and 996, which xterm.js 6.0.0 does not have). Claude
// Code's "auto" theme, for one, then asks for the background (OSC 11, answered
// by xterm.js) again and changes its colours while it runs.
import type { Terminal } from "@xterm/xterm";

const MODE = 2031;

interface Options {
	/** The terminal's background now, as #RRGGBB. */
	background: () => string;
	/** Writes to the program. */
	reply: (data: string) => void;
	/** Whether a program runs, rather than the shell showing a prompt. */
	programRuns: () => Promise<boolean>;
}

/** By the terminal's own background: a dark preset stays dark in a light app. */
function isLight(hex: string): boolean {
	const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
	return 0.299 * r + 0.587 * g + 0.114 * b > 127;
}

/** Returns what to call after the terminal's colours may have changed. */
export function trackColorScheme(term: Terminal, { background, reply, programRuns }: Options): () => Promise<void> {
	let wanted = false;
	let light = isLight(background());
	const scheme = () => `\x1b[?997;${isLight(background()) ? 2 : 1}n`;

	// "false" lets xterm.js handle the other modes in the same sequence.
	const setMode = (on: boolean) => (params: (number | number[])[]) => {
		if (params.includes(MODE)) wanted = on;
		return false;
	};
	term.parser.registerCsiHandler({ prefix: "?", final: "h" }, setMode(true));
	term.parser.registerCsiHandler({ prefix: "?", final: "l" }, setMode(false));
	term.parser.registerEscHandler({ final: "c" }, () => {
		wanted = false;
		return false;
	});
	term.parser.registerCsiHandler({ prefix: "?", final: "n" }, (params) => {
		if (params[0] !== 996) return false;
		reply(scheme());
		return true;
	});
	term.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, (params) => {
		if (params[0] !== MODE) return false;
		reply(`\x1b[?${MODE};${wanted ? 1 : 2}$y`);
		return true;
	});

	return async () => {
		const now = isLight(background());
		if (now === light) return;
		light = now;
		if (!wanted) return;
		// A program that was killed never took its request back; the shell
		// would show the answer as typed text.
		if (await programRuns()) reply(scheme());
		else wanted = false;
	};
}
