import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Terminal } from "@xterm/xterm";
import { trackColorScheme } from "./terminal-color-scheme";
import { getThemePreset, withWindowTransparency, THEME_PRESETS } from "./theme-presets";

// Against the real xterm.js, not a mock: the bug was in what xterm makes of
// the theme it is given.
let term: Terminal;
let holder: HTMLElement;

const write = (data: string) => new Promise<void>((done) => term.write(data, done));

beforeEach(() => {
	vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
	holder = document.createElement("div");
	document.body.append(holder);
});
afterEach(() => {
	term.dispose();
	holder.remove();
	vi.unstubAllGlobals();
});

describe("what xterm makes of a transparent theme (FR-15)", () => {
	function open(id: string, resolved: "dark" | "light", transparency: number) {
		term = new Terminal({ allowProposedApi: true, theme: withWindowTransparency(getThemePreset(id, resolved).theme, transparency) });
		term.open(holder);
	}

	async function askBackground(): Promise<string> {
		let answer = "";
		term.onData((data) => (answer += data));
		await write("\x1b]11;?\x07");
		return answer;
	}

	it("answers a question for the background (OSC 11) with the light colour, not black", async () => {
		open("app-default", "light", 0.2);
		expect(await askBackground()).toBe("\x1b]11;rgb:f3f3/f4f4/f7f7\x1b\\");
	});

	it.each(THEME_PRESETS.map((p) => p.id))("answers the same with and without transparency: %s", async (id) => {
		open(id, "light", 0);
		const opaque = await askBackground();
		term.dispose();
		holder.replaceChildren();
		open(id, "light", 1);
		expect(await askBackground()).toBe(opaque);
	});

	it("draws reversed text in the background colour, not in black", () => {
		open("app-default", "light", 0.2);
		const css = [...holder.querySelectorAll("style")].map((s) => s.textContent).join("");
		expect(css).toMatch(/\.xterm-fg-257 \{ color: #f3f4f7/i);
	});
});

describe("trackColorScheme() — modes 2031 and 996", () => {
	const DARK = "\x1b[?997;1n";
	const LIGHT = "\x1b[?997;2n";
	let background: string;
	let running: boolean;
	let replies: string[];
	let changed: () => Promise<void>;

	beforeEach(() => {
		background = "#0D0F14";
		running = true;
		replies = [];
		term = new Terminal({ allowProposedApi: true });
		changed = trackColorScheme(term, {
			background: () => background,
			reply: (data) => replies.push(data),
			programRuns: async () => running,
		});
	});

	it("tells a program that asked for it when the terminal turns light and dark again", async () => {
		await write("\x1b[?2031h");
		background = "#F3F4F7";
		await changed();
		background = "#282A36";
		await changed();
		expect(replies).toEqual([LIGHT, DARK]);
	});

	it("says nothing to a program that did not ask, or that took it back", async () => {
		background = "#F3F4F7";
		await changed();
		await write("\x1b[?2031h\x1b[?2031l");
		background = "#0D0F14";
		await changed();
		await write("\x1b[?2031h\x1bc");
		background = "#F3F4F7";
		await changed();
		expect(replies).toEqual([]);
	});

	it("says nothing when the colours change but dark stays dark", async () => {
		await write("\x1b[?2031h");
		background = "#282A36";
		await changed();
		expect(replies).toEqual([]);
	});

	it("types nothing into the shell after the program that asked was killed", async () => {
		await write("\x1b[?2031h");
		running = false;
		background = "#F3F4F7";
		await changed();
		running = true;
		background = "#0D0F14";
		await changed();
		expect(replies).toEqual([]);
	});

	it("answers when a program asks for the scheme or whether the mode exists", async () => {
		background = "#F3F4F7";
		await write("\x1b[?996n\x1b[?2031$p\x1b[?2031h\x1b[?2031$p");
		expect(replies).toEqual([LIGHT, "\x1b[?2031;2$y", "\x1b[?2031;1$y"]);
	});

	it("leaves other modes in the same sequence to xterm", async () => {
		await write("\x1b[?2031;2004h");
		expect(term.modes.bracketedPasteMode).toBe(true);
	});
});
