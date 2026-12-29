// FR-13 non-sensitive preferences (theme, keybindings, sidebar position) —
// loaded independently of appStore's project-data state (ADR-0009): this
// store's `load()` must be safe to call before `initStore`.
import { getSettings, saveSettings, type SettingsDto, type SidebarPosition, type ThemeMode } from "$lib/api";
import { DEFAULT_KEYBINDINGS } from "$lib/keybindings";

/** FR-18 (design v3.7): the sidebar resize handle's px bounds and default.
 *  Deliberate duplication of `tokens.css`'s `--sidebar-width*` (which are rem)
 *  and `settings_store`'s clamp (which guards hand-edited files): the drag is
 *  a pixel measurement, and each layer needs its own copy at its own units.
 *  Keep all three in lockstep — `settings.svelte.test.ts` pins the range. */
export const SIDEBAR_WIDTH_DEFAULT = 260;
export const SIDEBAR_WIDTH_MIN = 180;
export const SIDEBAR_WIDTH_MAX = 480;

/** FR-21: the lengths Settings offers, and the default. Mirrors
 *  settings_store's SCROLLBACK_CHOICES / SCROLLBACK_DEFAULT. */
export const SCROLLBACK_CHOICES = [1000, 5000, 20000];
export const SCROLLBACK_DEFAULT = 5000;

/** Rounds and clamps any width into the documented range. The optional
 *  `max` lets a caller apply the 50%-of-app-width cap on top of the token
 *  bound without ever going below the hard floor (components.md, Sidebar
 *  layout). */
export function clampSidebarWidth(width: number, max = SIDEBAR_WIDTH_MAX): number {
	const ceiling = Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, max));
	return Math.round(Math.min(ceiling, Math.max(SIDEBAR_WIDTH_MIN, width)));
}

class SettingsStore {
	themePreset = $state("app-default");
	// Starts at the real defaults (not empty placeholders) so e.g.
	// TerminalPane's clipboard shortcuts work correctly even in the brief
	// window before load() resolves, not just after.
	keybindings = $state<Record<string, string>>({ ...DEFAULT_KEYBINDINGS });
	sidebarPosition = $state<SidebarPosition>("left");
	// FR-18 (design v3.7) — the sidebar's width in px. Starts at the real
	// default for the same reason keybindings/themeMode do: the shell renders
	// before load() resolves and must not flash a placeholder width.
	sidebarWidth = $state(SIDEBAR_WIDTH_DEFAULT);
	/** The width last known to be on disk. Every pointermove during a drag
	 *  writes `sidebarWidth` via `previewSidebarWidth` without saving, so the
	 *  usual "previous = current value" rollback target would already equal
	 *  the new value by the time a save at drag-end fails. */
	private persistedSidebarWidth = SIDEBAR_WIDTH_DEFAULT;
	// design.md §4.1a (v2.5). Starts at the real default ("dark") for the
	// same reason keybindings starts at DEFAULT_KEYBINDINGS above — the
	// migration prompt (or the app shell) renders before load() resolves
	// and must not flash a placeholder theme.
	themeMode = $state<ThemeMode>("dark");
	// FR-14 (design.md §4.6). 0 = fully opaque, matching the backend
	// default: the app looks exactly as it did until the user opts in.
	glassIntensity = $state(0);
	// FR-15 (design.md §4.7). 0 = fully opaque window, matching the backend
	// default — the app looks unchanged until the user opts in.
	windowTransparency = $state(0);
	// FR-11 (components.md "Sidebar Folder") — per-folder expand/collapse,
	// keyed by folder id. A folder id absent here renders expanded (see
	// `isFolderExpanded`), so this starts empty rather than needing a
	// placeholder per folder.
	folderExpanded = $state<Record<string, boolean>>({});
	// FR-19 — defaults to on, matching the backend: a pre-FR-19 install gets
	// session restore without having to find the toggle.
	restoreSession = $state(true);
	// FR-21 — read by every open TerminalPane.
	scrollbackLines = $state(SCROLLBACK_DEFAULT);
	// FR-22 — read by command-notify.ts.
	notifyCommandFinished = $state(true);
	loaded = $state(false);

	async load(): Promise<void> {
		const settings = await getSettings();
		this.apply(settings);
		this.loaded = true;
	}

	private apply(settings: SettingsDto): void {
		this.themePreset = settings.themePreset;
		this.keybindings = settings.keybindings;
		this.sidebarPosition = settings.sidebarPosition;
		this.sidebarWidth = clampSidebarWidth(settings.sidebarWidth);
		this.persistedSidebarWidth = this.sidebarWidth;
		this.glassIntensity = settings.glassIntensity;
		this.windowTransparency = settings.windowTransparency;
		this.themeMode = settings.themeMode;
		this.folderExpanded = settings.folderExpanded;
		this.restoreSession = settings.restoreSession ?? true;
		this.scrollbackLines = settings.scrollbackLines ?? SCROLLBACK_DEFAULT;
		this.notifyCommandFinished = settings.notifyCommandFinished ?? true;
	}

	private toDto(): SettingsDto {
		return {
			themePreset: this.themePreset,
			keybindings: this.keybindings,
			sidebarPosition: this.sidebarPosition,
			sidebarWidth: this.sidebarWidth,
			glassIntensity: this.glassIntensity,
			windowTransparency: this.windowTransparency,
			themeMode: this.themeMode,
			folderExpanded: this.folderExpanded,
			restoreSession: this.restoreSession,
			scrollbackLines: this.scrollbackLines,
			notifyCommandFinished: this.notifyCommandFinished,
		};
	}

	/** A folder id absent from `folderExpanded` renders expanded —
	 *  components.md's Anatomy table gives "expanded" as the default state,
	 *  so callers never need to special-case a folder's first toggle. */
	isFolderExpanded(folderId: string): boolean {
		return this.folderExpanded[folderId] ?? true;
	}

	/** Every setter here autosaves immediately (components.md, Settings Panel
	 * pattern) and rolls the in-memory value back if the save fails, so the
	 * UI never shows a value that isn't actually persisted. */
	async setThemePreset(id: string): Promise<void> {
		const previous = this.themePreset;
		this.themePreset = id;
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.themePreset = previous;
			throw e;
		}
	}

	async setSidebarPosition(position: SidebarPosition): Promise<void> {
		const previous = this.sidebarPosition;
		this.sidebarPosition = position;
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.sidebarPosition = previous;
			throw e;
		}
	}

	async setThemeMode(mode: ThemeMode): Promise<void> {
		const previous = this.themeMode;
		this.themeMode = mode;
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.themeMode = previous;
			throw e;
		}
	}

	/** FR-14. Clamped here as well as backend-side so a caller can't drive
	 *  --glass-intensity past the contrast-verified floors in tokens.css
	 *  (design.md §4.6) — those floors are the whole reason no slider
	 *  position can fail AA. */
	async setGlassIntensity(intensity: number): Promise<void> {
		const previous = this.glassIntensity;
		this.glassIntensity = Math.min(1, Math.max(0, intensity));
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.glassIntensity = previous;
			throw e;
		}
	}

	/** FR-15. Clamped here and backend-side, same as setGlassIntensity —
	 *  out-of-range would drive --window-transparency past the scrim floor
	 *  that keeps primary text readable over an arbitrary wallpaper
	 *  (design.md §4.7). */
	async setWindowTransparency(transparency: number): Promise<void> {
		const previous = this.windowTransparency;
		this.windowTransparency = Math.min(1, Math.max(0, transparency));
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.windowTransparency = previous;
			throw e;
		}
	}

	/** FR-18 (design v3.7): live drag feedback. Updates the rendered width
	 *  without writing settings.json on every pointermove — a drag emits
	 *  dozens of these per second, and none of them is a decision yet. The
	 *  drag must end with `setSidebarWidth` (pointerup / key press); a
	 *  preview alone is never persisted. */
	previewSidebarWidth(width: number, max?: number): void {
		this.sidebarWidth = clampSidebarWidth(width, max);
	}

	/** FR-18: persists the width. Clamped here as well as backend-side, same
	 *  stance as the FR-14/FR-15 sliders — a caller can't drive the sidebar
	 *  outside the documented range (or below the 50%-of-window cap the
	 *  caller passes as `max`). Rolls back to the last *persisted* width on
	 *  failure, not to whatever the drag last previewed. */
	async setSidebarWidth(width: number, max?: number): Promise<void> {
		const clamped = clampSidebarWidth(width, max);
		this.sidebarWidth = clamped;
		try {
			await saveSettings(this.toDto());
			this.persistedSidebarWidth = clamped;
		} catch (e) {
			this.sidebarWidth = this.persistedSidebarWidth;
			throw e;
		}
	}

	/** FR-19. Takes effect on the next launch; never touches the saved layout. */
	async setRestoreSession(enabled: boolean): Promise<void> {
		const previous = this.restoreSession;
		this.restoreSession = enabled;
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.restoreSession = previous;
			throw e;
		}
	}

	/** FR-22 */
	async setNotifyCommandFinished(enabled: boolean): Promise<void> {
		const previous = this.notifyCommandFinished;
		this.notifyCommandFinished = enabled;
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.notifyCommandFinished = previous;
			throw e;
		}
	}

	/** FR-21. Unlike the other setters, not optimistic: open terminals apply the
	 *  value at once, and lines trimmed by a shorter length can't be restored
	 *  by rolling back after a failed save. */
	async setScrollbackLines(lines: number): Promise<void> {
		await saveSettings({ ...this.toDto(), scrollbackLines: lines });
		this.scrollbackLines = lines;
	}

	async setKeybinding(actionId: string, combo: string): Promise<void> {
		const previous = this.keybindings;
		this.keybindings = { ...this.keybindings, [actionId]: combo };
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.keybindings = previous;
			throw e;
		}
	}

	/** FR-11 — persists a folder's expand/collapse state across restarts.
	 *  Same optimistic-update-with-rollback shape as every other setter
	 *  here, so a failed save never leaves the sidebar showing a state that
	 *  isn't actually on disk. */
	async setFolderExpanded(folderId: string, expanded: boolean): Promise<void> {
		const previous = this.folderExpanded;
		this.folderExpanded = { ...this.folderExpanded, [folderId]: expanded };
		try {
			await saveSettings(this.toDto());
		} catch (e) {
			this.folderExpanded = previous;
			throw e;
		}
	}
}

export const settingsStore = new SettingsStore();
