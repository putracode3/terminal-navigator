import { describe, it, expect, vi, beforeEach } from "vitest";

const getSettingsMock = vi.fn();
const saveSettingsMock = vi.fn();
vi.mock("$lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("$lib/api")>();
	return {
		...actual,
		getSettings: (...args: unknown[]) => getSettingsMock(...args),
		saveSettings: (...args: unknown[]) => saveSettingsMock(...args),
	};
});

import {
	settingsStore,
	SIDEBAR_WIDTH_DEFAULT,
	SIDEBAR_WIDTH_MAX,
	SIDEBAR_WIDTH_MIN,
	clampSidebarWidth,
} from "./settings.svelte";
import { DEFAULT_KEYBINDINGS } from "$lib/keybindings";
import type { SettingsDto } from "$lib/api";

function dto(overrides: Partial<SettingsDto> = {}): SettingsDto {
	return {
		themePreset: "app-default",
		keybindings: { ...DEFAULT_KEYBINDINGS },
		sidebarPosition: "left",
		sidebarWidth: 260,
		glassIntensity: 0,
		windowTransparency: 0,
		themeMode: "dark",
		folderExpanded: {},
		restoreSession: true,
		scrollbackLines: 5000,
		notifyCommandFinished: true,
		...overrides,
	};
}

beforeEach(() => {
	getSettingsMock.mockReset();
	saveSettingsMock.mockReset();
	saveSettingsMock.mockResolvedValue(undefined);
	// Reset the singleton back to its as-constructed defaults — load()'s own
	// job is exactly to move it away from these, so tests must start here.
	settingsStore.themePreset = "app-default";
	settingsStore.keybindings = { ...DEFAULT_KEYBINDINGS };
	settingsStore.sidebarPosition = "left";
	settingsStore.sidebarWidth = SIDEBAR_WIDTH_DEFAULT;
	settingsStore.glassIntensity = 0;
	settingsStore.windowTransparency = 0;
	settingsStore.themeMode = "dark";
	settingsStore.folderExpanded = {};
	settingsStore.restoreSession = true;
	settingsStore.scrollbackLines = 5000;
	settingsStore.notifyCommandFinished = true;
	settingsStore.loaded = false;
});

describe("settingsStore — construction (before load() ever runs)", () => {
	it("starts with real defaults, not empty placeholders, so e.g. clipboard shortcuts work before load() resolves", () => {
		expect(settingsStore.themePreset).toBe("app-default");
		expect(settingsStore.keybindings).toEqual(DEFAULT_KEYBINDINGS);
		expect(settingsStore.sidebarPosition).toBe("left");
		expect(settingsStore.loaded).toBe(false);
	});
});

describe("settingsStore.load()", () => {
	it("applies every field from getSettings() and flips loaded to true", async () => {
		getSettingsMock.mockResolvedValue(
			dto({ themePreset: "dracula", sidebarPosition: "right", keybindings: { ...DEFAULT_KEYBINDINGS, "clipboard.copy": "Ctrl+Alt+C" } }),
		);

		await settingsStore.load();

		expect(settingsStore.themePreset).toBe("dracula");
		expect(settingsStore.sidebarPosition).toBe("right");
		expect(settingsStore.keybindings["clipboard.copy"]).toBe("Ctrl+Alt+C");
		expect(settingsStore.loaded).toBe(true);
	});

	it("overwrites whatever was already in the store, not just fills gaps (replace, not merge)", async () => {
		settingsStore.themePreset = "nord";
		settingsStore.sidebarPosition = "right";
		getSettingsMock.mockResolvedValue(dto({ themePreset: "solarized-dark", sidebarPosition: "left" }));

		await settingsStore.load();

		expect(settingsStore.themePreset).toBe("solarized-dark");
		expect(settingsStore.sidebarPosition).toBe("left");
	});

	it("calls getSettings() with no arguments (load() takes none itself — callable before initStore)", async () => {
		getSettingsMock.mockResolvedValue(dto());

		await settingsStore.load();

		expect(getSettingsMock).toHaveBeenCalledWith();
	});

	it("leaves loaded false and the previous values untouched if getSettings() rejects", async () => {
		settingsStore.themePreset = "nord";
		getSettingsMock.mockRejectedValue(new Error("IPC failure"));

		await expect(settingsStore.load()).rejects.toThrow("IPC failure");

		expect(settingsStore.loaded).toBe(false);
		expect(settingsStore.themePreset).toBe("nord");
	});
});

describe("settingsStore.setGlassIntensity() — FR-14", () => {
	it("clamps out-of-range values into 0..1 rather than passing them through", async () => {
		await settingsStore.setGlassIntensity(1.7);
		expect(settingsStore.glassIntensity).toBe(1);

		await settingsStore.setGlassIntensity(-0.4);
		expect(settingsStore.glassIntensity).toBe(0);

		// The clamped value — not the caller's raw one — is what gets persisted.
		expect(saveSettingsMock).toHaveBeenLastCalledWith(expect.objectContaining({ glassIntensity: 0 }));
	});

	it("rolls the value back when the save fails, so the UI never shows an unpersisted setting", async () => {
		await settingsStore.setGlassIntensity(0.5);
		saveSettingsMock.mockRejectedValueOnce(new Error("disk full"));

		await expect(settingsStore.setGlassIntensity(0.9)).rejects.toThrow("disk full");

		expect(settingsStore.glassIntensity).toBe(0.5);
	});

	it("round-trips through load() like every other field", async () => {
		getSettingsMock.mockResolvedValue(dto({ glassIntensity: 0.35 }));

		await settingsStore.load();

		expect(settingsStore.glassIntensity).toBe(0.35);
	});
});

describe("settingsStore.setThemeMode() — design.md §4.1a, v2.5", () => {
	it("applies immediately and persists", async () => {
		await settingsStore.setThemeMode("light");

		expect(settingsStore.themeMode).toBe("light");
		expect(saveSettingsMock).toHaveBeenLastCalledWith(expect.objectContaining({ themeMode: "light" }));
	});

	it("rolls back when the save fails, same as every other autosaving setter", async () => {
		await settingsStore.setThemeMode("light");
		saveSettingsMock.mockRejectedValueOnce(new Error("disk full"));

		await expect(settingsStore.setThemeMode("system")).rejects.toThrow("disk full");

		expect(settingsStore.themeMode).toBe("light");
	});

	it("round-trips through load() like every other field", async () => {
		getSettingsMock.mockResolvedValue(dto({ themeMode: "system" }));

		await settingsStore.load();

		expect(settingsStore.themeMode).toBe("system");
	});
});

describe("settingsStore.setWindowTransparency() — FR-15", () => {
	it("clamps out-of-range values into 0..1", async () => {
		await settingsStore.setWindowTransparency(2.5);
		expect(settingsStore.windowTransparency).toBe(1);

		await settingsStore.setWindowTransparency(-1);
		expect(settingsStore.windowTransparency).toBe(0);
		expect(saveSettingsMock).toHaveBeenLastCalledWith(
			expect.objectContaining({ windowTransparency: 0 }),
		);
	});

	it("rolls back when the save fails", async () => {
		await settingsStore.setWindowTransparency(0.4);
		saveSettingsMock.mockRejectedValueOnce(new Error("disk full"));

		await expect(settingsStore.setWindowTransparency(0.8)).rejects.toThrow("disk full");

		expect(settingsStore.windowTransparency).toBe(0.4);
	});

	it("is independent of glass intensity — ADR-0012 keeps the two effects separate", async () => {
		await settingsStore.setGlassIntensity(0.9);
		await settingsStore.setWindowTransparency(0.3);

		expect(settingsStore.glassIntensity).toBe(0.9);
		expect(settingsStore.windowTransparency).toBe(0.3);
		expect(saveSettingsMock).toHaveBeenLastCalledWith(
			expect.objectContaining({ glassIntensity: 0.9, windowTransparency: 0.3 }),
		);
	});
});

describe("settingsStore.isFolderExpanded() / setFolderExpanded() — FR-11", () => {
	it("treats a folder absent from the map as expanded (components.md's documented default)", () => {
		expect(settingsStore.isFolderExpanded("unknown-folder")).toBe(true);
	});

	it("applies immediately and persists, keyed by folder id", async () => {
		await settingsStore.setFolderExpanded("folder-1", false);

		expect(settingsStore.isFolderExpanded("folder-1")).toBe(false);
		expect(saveSettingsMock).toHaveBeenLastCalledWith(
			expect.objectContaining({ folderExpanded: { "folder-1": false } }),
		);
	});

	it("tracks multiple folders independently", async () => {
		await settingsStore.setFolderExpanded("folder-1", false);
		await settingsStore.setFolderExpanded("folder-2", false);
		await settingsStore.setFolderExpanded("folder-1", true);

		expect(settingsStore.isFolderExpanded("folder-1")).toBe(true);
		expect(settingsStore.isFolderExpanded("folder-2")).toBe(false);
	});

	it("rolls back when the save fails, same as every other autosaving setter", async () => {
		await settingsStore.setFolderExpanded("folder-1", false);
		saveSettingsMock.mockRejectedValueOnce(new Error("disk full"));

		await expect(settingsStore.setFolderExpanded("folder-1", true)).rejects.toThrow("disk full");

		expect(settingsStore.isFolderExpanded("folder-1")).toBe(false);
	});

	it("round-trips through load() like every other field", async () => {
		getSettingsMock.mockResolvedValue(dto({ folderExpanded: { "folder-1": false } }));

		await settingsStore.load();

		expect(settingsStore.isFolderExpanded("folder-1")).toBe(false);
		expect(settingsStore.isFolderExpanded("folder-2")).toBe(true);
	});
});

describe("settingsStore — sidebar width (FR-18, design v3.7)", () => {
	it("starts at the design token default before load() resolves (no placeholder width flash)", () => {
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT);
		expect(SIDEBAR_WIDTH_DEFAULT).toBe(260);
	});

	it("pins the clamp range to the design tokens' px equivalents (180–480)", () => {
		expect(SIDEBAR_WIDTH_MIN).toBe(180);
		expect(SIDEBAR_WIDTH_MAX).toBe(480);
	});

	it("clamps out-of-range widths rather than passing them through", async () => {
		await settingsStore.setSidebarWidth(9999);
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_MAX);
		expect(saveSettingsMock).toHaveBeenLastCalledWith(
			expect.objectContaining({ sidebarWidth: SIDEBAR_WIDTH_MAX }),
		);

		await settingsStore.setSidebarWidth(1);
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_MIN);
	});

	it("applies the caller's 50%-of-window cap, but never below the hard floor", () => {
		// A 400px window would cap at 200px.
		expect(clampSidebarWidth(400, 200)).toBe(200);
		// A tiny 200px window must not drag the sidebar under its floor.
		expect(clampSidebarWidth(400, 100)).toBe(SIDEBAR_WIDTH_MIN);
		// The token max still wins over a very wide window.
		expect(clampSidebarWidth(900, 5000)).toBe(SIDEBAR_WIDTH_MAX);
	});

	it("rounds fractional drag coordinates to whole pixels (persisted as an integer)", async () => {
		await settingsStore.setSidebarWidth(301.6);
		expect(settingsStore.sidebarWidth).toBe(302);
		expect(saveSettingsMock).toHaveBeenLastCalledWith(expect.objectContaining({ sidebarWidth: 302 }));
	});

	it("previewSidebarWidth updates the rendered width without saving", () => {
		settingsStore.previewSidebarWidth(340);

		expect(settingsStore.sidebarWidth).toBe(340);
		expect(saveSettingsMock).not.toHaveBeenCalled();
	});

	it("rolls back to the last *persisted* width when the drag-end save fails — not to the last previewed one", async () => {
		await settingsStore.setSidebarWidth(300);
		settingsStore.previewSidebarWidth(420);
		saveSettingsMock.mockRejectedValueOnce(new Error("disk full"));

		await expect(settingsStore.setSidebarWidth(420)).rejects.toThrow("disk full");

		expect(settingsStore.sidebarWidth).toBe(300);
	});

	it("round-trips through load() like every other field, clamping a hand-edited file", async () => {
		getSettingsMock.mockResolvedValue(dto({ sidebarWidth: 9000 }));
		await settingsStore.load();
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_MAX);

		getSettingsMock.mockResolvedValue(dto({ sidebarWidth: 315 }));
		await settingsStore.load();
		expect(settingsStore.sidebarWidth).toBe(315);
	});
});

describe("settingsStore.restoreSession — FR-19", () => {
	it("defaults to on before load() has run", () => {
		expect(settingsStore.restoreSession).toBe(true);
	});

	it("load() applies the stored value, and treats a payload that lacks the field as on", async () => {
		getSettingsMock.mockResolvedValue(dto({ restoreSession: false }));
		await settingsStore.load();
		expect(settingsStore.restoreSession).toBe(false);

		const withoutField: Partial<SettingsDto> = dto();
		delete withoutField.restoreSession;
		getSettingsMock.mockResolvedValue(withoutField);
		await settingsStore.load();
		expect(settingsStore.restoreSession).toBe(true);
	});

	it("setRestoreSession() saves the new value alongside every other setting", async () => {
		await settingsStore.setRestoreSession(false);

		expect(settingsStore.restoreSession).toBe(false);
		expect(saveSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({ restoreSession: false, themePreset: "app-default" }),
		);
	});

	it("rolls the in-memory value back if the save fails", async () => {
		saveSettingsMock.mockRejectedValue(new Error("disk full"));
		await expect(settingsStore.setRestoreSession(false)).rejects.toThrow("disk full");
		expect(settingsStore.restoreSession).toBe(true);
	});
});

describe("settingsStore.scrollbackLines — FR-21", () => {
	it("load() applies the stored value, and treats a payload that lacks the field as the default", async () => {
		getSettingsMock.mockResolvedValue(dto({ scrollbackLines: 20000 }));
		await settingsStore.load();
		expect(settingsStore.scrollbackLines).toBe(20000);

		const withoutField: Partial<SettingsDto> = dto();
		delete withoutField.scrollbackLines;
		getSettingsMock.mockResolvedValue(withoutField);
		await settingsStore.load();
		expect(settingsStore.scrollbackLines).toBe(5000);
	});

	it("setScrollbackLines() saves the new value alongside every other setting", async () => {
		await settingsStore.setScrollbackLines(1000);
		expect(settingsStore.scrollbackLines).toBe(1000);
		expect(saveSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({ scrollbackLines: 1000, themePreset: "app-default" }),
		);
	});

	// Trimming cannot be undone, so an open terminal must not see a value that
	// turns out not to be saved.
	it("changes the value only once the save has succeeded", async () => {
		let finishSave: (() => void) | undefined;
		saveSettingsMock.mockReturnValue(new Promise<void>((resolve) => (finishSave = resolve)));
		const pending = settingsStore.setScrollbackLines(1000);
		expect(settingsStore.scrollbackLines).toBe(5000);
		finishSave!();
		await pending;
		expect(settingsStore.scrollbackLines).toBe(1000);

		saveSettingsMock.mockRejectedValue(new Error("disk full"));
		await expect(settingsStore.setScrollbackLines(20000)).rejects.toThrow("disk full");
		expect(settingsStore.scrollbackLines).toBe(1000);
	});
});

describe("settingsStore.notifyCommandFinished — FR-22", () => {
	it("load() applies the stored value, and treats a payload that lacks the field as on", async () => {
		getSettingsMock.mockResolvedValue(dto({ notifyCommandFinished: false }));
		await settingsStore.load();
		expect(settingsStore.notifyCommandFinished).toBe(false);

		const withoutField: Partial<SettingsDto> = dto();
		delete withoutField.notifyCommandFinished;
		getSettingsMock.mockResolvedValue(withoutField);
		await settingsStore.load();
		expect(settingsStore.notifyCommandFinished).toBe(true);
	});

	it("saves the new value, and rolls it back if the save fails", async () => {
		await settingsStore.setNotifyCommandFinished(false);
		expect(saveSettingsMock).toHaveBeenCalledWith(expect.objectContaining({ notifyCommandFinished: false }));

		saveSettingsMock.mockRejectedValue(new Error("disk full"));
		await expect(settingsStore.setNotifyCommandFinished(true)).rejects.toThrow("disk full");
		expect(settingsStore.notifyCommandFinished).toBe(false);
	});
});
