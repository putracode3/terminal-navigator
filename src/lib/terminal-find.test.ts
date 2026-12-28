import { describe, it, expect } from "vitest";
import { FIND_HIGHLIGHT_LIMIT, formatFindCount, searchDecorations } from "./terminal-find";
import { THEME_PRESETS, getThemePreset } from "./theme-presets";
import type { ITheme } from "@xterm/xterm";

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const v = parseInt(hex.slice(i, i + 2), 16) / 255;
		return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

const THEMES: [string, ITheme][] = [
	...THEME_PRESETS.map((p): [string, ITheme] => [p.id, p.theme]),
	["app-default (light)", getThemePreset("app-default", "light").theme],
];

describe("formatFindCount", () => {
	it("shows the 1-based position and the total", () => {
		expect(formatFindCount({ index: 2, count: 24 })).toBe("3/24");
	});
	it("says so when nothing matches", () => {
		expect(formatFindCount({ index: -1, count: 0 })).toBe("No results");
	});
	it("marks a total that hit the highlight limit as a lower bound", () => {
		expect(formatFindCount({ index: 4, count: FIND_HIGHLIGHT_LIMIT })).toBe(`5/${FIND_HIGHLIGHT_LIMIT}+`);
	});
	it("omits the position when the current match lies beyond the limit", () => {
		expect(formatFindCount({ index: -1, count: FIND_HIGHLIGHT_LIMIT })).toBe(`${FIND_HIGHLIGHT_LIMIT}+`);
	});
});

describe.each(THEMES)("find and selection colours — %s", (_id, theme) => {
	const bg = theme.background!;
	const fg = theme.foreground!;

	it("keeps default text readable on a highlighted match", () => {
		const { matchBackground } = searchDecorations(theme);
		expect(matchBackground).toMatch(/^#[0-9a-f]{6}$/i); // the addon accepts #RRGGBB only
		expect(contrast(matchBackground!, fg)).toBeGreaterThanOrEqual(3);
		expect(contrast(matchBackground!, bg)).toBeGreaterThanOrEqual(1.2);
	});

	it("outlines the current match with at least 3:1 against the background", () => {
		expect(contrast(searchDecorations(theme).activeMatchBorder!, bg)).toBeGreaterThanOrEqual(3);
	});

	// xterm's default selection is 30% white, which vanishes on a light
	// background (1.00-1.03:1) and swallows Solarized Dark's grey text.
	it("shows selected text visibly and readably", () => {
		const v = Math.round;
		const defaultSelection =
			"#" +
			[1, 3, 5]
				.map((i) => parseInt(bg.slice(i, i + 2), 16))
				.map((c) => v(c + (255 - c) * 0.3).toString(16).padStart(2, "0"))
				.join("");
		const selection = theme.selectionBackground ?? defaultSelection;
		expect(contrast(selection, bg)).toBeGreaterThanOrEqual(1.2);
		expect(contrast(selection, fg)).toBeGreaterThanOrEqual(3);
	});
});
