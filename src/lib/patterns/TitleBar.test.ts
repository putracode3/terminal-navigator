import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { resetTooltipForTests } from "$lib/tooltip";
// imported as JSON (tsconfig `resolveJsonModule`) rather than read via node:fs
// — this repo has no @types/node, so fs/path/url builtins fail `npm run check`
import capabilities from "../../../src-tauri/capabilities/default.json";

const minimizeMock = vi.fn();
const toggleMaximizeMock = vi.fn();
const closeMock = vi.fn();
const isMaximizedMock = vi.fn();
const onResizedMock = vi.fn();
vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: () => ({
		minimize: (...args: unknown[]) => minimizeMock(...args),
		toggleMaximize: (...args: unknown[]) => toggleMaximizeMock(...args),
		close: (...args: unknown[]) => closeMock(...args),
		isMaximized: (...args: unknown[]) => isMaximizedMock(...args),
		onResized: (...args: unknown[]) => onResizedMock(...args),
	}),
}));

// TitleBar renders ProjectFormModal/SettingsModal (both closed by default) —
// their own Tauri-facing imports still resolve at module load, same reason
// Sidebar.test.ts (pre-v2.8) had to mock this for the same transitively
// rendered ProjectFormModal.
vi.mock("@tauri-apps/plugin-dialog", () => ({
	save: vi.fn(),
	open: vi.fn(),
}));

import TitleBar from "./TitleBar.svelte";
import { appStore } from "$lib/stores/app.svelte";
import { remoteStore } from "$lib/stores/remote.svelte";
import type { SidebarEntryDto } from "$lib/api";
import { settingsStore } from "$lib/stores/settings.svelte";
import { terminalStore } from "$lib/stores/terminal.svelte";
import { registerTerminalHandle, __resetTerminalRegistryForTests, type TerminalHandle } from "$lib/terminal-registry";

beforeEach(() => {
	resetTooltipForTests();
	minimizeMock.mockReset();
	toggleMaximizeMock.mockReset();
	closeMock.mockReset();
	isMaximizedMock.mockReset();
	onResizedMock.mockReset();
	isMaximizedMock.mockResolvedValue(false);
	onResizedMock.mockResolvedValue(() => {});
	appStore.ready = true;
	appStore.search = "";
	appStore.sidebarHidden = false;
	appStore.clearFilters();
	appStore.searchFocusRequest = 0;
});


/** v3.17: tooltips are the themed `tooltip` action, not the native `title`.
 *  Keyboard focus shows it immediately, so tests use focus rather than timers. */
function tooltipFor(el: HTMLElement): string | null {
	document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })); // :focus-visible needs keyboard modality
	el.focus();
	const t = document.querySelector('.tn-tooltip[data-open="true"]');
	const text = t ? t.textContent : null;
	el.blur();
	return text;
}

describe("TitleBar — window controls", () => {
	it("clicking Minimize calls the window's minimize command", async () => {
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "Minimize" }));

		expect(minimizeMock).toHaveBeenCalled();
	});

	it("clicking Close calls the window's close command", async () => {
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "Close" }));

		expect(closeMock).toHaveBeenCalled();
	});

	it("clicking Maximize toggles the window's maximize state", async () => {
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "Maximize" }));

		expect(toggleMaximizeMock).toHaveBeenCalled();
	});

	it("shows Restore instead of Maximize once the window reports maximized", async () => {
		isMaximizedMock.mockResolvedValue(true);
		render(TitleBar);

		expect(await screen.findByRole("button", { name: "Restore" })).toBeInTheDocument();
	});
});

describe("TitleBar — sidebar toggle (relocated from Sidebar.svelte, v2.8)", () => {
	it("clicking 'Sidebar' sets appStore.sidebarHidden and flips aria-expanded (v3.11)", async () => {
		render(TitleBar);
		const btn = screen.getByRole("button", { name: "Sidebar" });
		expect(btn).toHaveAttribute("aria-expanded", "true");

		await fireEvent.click(btn);

		expect(appStore.sidebarHidden).toBe(true);
		expect(screen.getByRole("button", { name: "Sidebar" })).toHaveAttribute("aria-expanded", "false");
	});
});

describe("TitleBar — filter menu (v3.18, was the v3.5 active-only toggle)", () => {
	const funnel = () => screen.getByRole("button", { name: "Filter projects" });

	it("opens a menu of two checkable filters (Active has its own button, v3.22) and reports aria-expanded", async () => {
		render(TitleBar);
		expect(funnel()).toHaveAttribute("aria-haspopup", "menu");
		expect(funnel()).toHaveAttribute("aria-expanded", "false");

		await fireEvent.click(funnel());

		expect(funnel()).toHaveAttribute("aria-expanded", "true");
		expect(screen.queryByRole("menuitemcheckbox", { name: "Active projects" })).toBeNull();
		for (const name of ["Invalid path", "Git changes"]) {
			expect(screen.getByRole("menuitemcheckbox", { name })).toHaveAttribute("aria-checked", "false");
		}
	});

	it("toggling an item flips that filter only and keeps the menu open", async () => {
		render(TitleBar);
		await fireEvent.click(funnel());

		await fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Git changes" }));
		await fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Invalid path" }));

		expect(appStore.sidebarFilters).toEqual({ active: false, invalid: true, dirty: true });
		expect(screen.getByRole("menuitemcheckbox", { name: "Git changes" })).toHaveAttribute("aria-checked", "true");
		expect(screen.getByRole("menu")).toBeInTheDocument();
	});

	it("offers 'Clear filters' only while a menu filter is on, and it resets the menu's filters but not Active terminals", async () => {
		render(TitleBar);
		await fireEvent.click(funnel());
		expect(screen.queryByRole("menuitem", { name: "Clear filters" })).toBeNull();

		appStore.toggleFilter("active");
		await tick();
		expect(screen.queryByRole("menuitem", { name: "Clear filters" })).toBeNull();
		appStore.toggleFilter("dirty");
		appStore.toggleFilter("invalid");
		await tick();
		await fireEvent.click(screen.getByRole("menuitem", { name: "Clear filters" }));

		expect(appStore.sidebarFilters).toEqual({ active: true, invalid: false, dirty: false });
	});

	it("opening the menu asks for a fresh git pass", async () => {
		render(TitleBar);
		const before = appStore.dirtyRefreshRequest;
		await fireEvent.click(funnel());
		expect(appStore.dirtyRefreshRequest).toBe(before + 1);
	});

	it("tooltip carries the number of filters on; the funnel wrapper is marked while any is on", async () => {
		render(TitleBar);
		expect(tooltipFor(funnel())).toBe("Filter projects");
		appStore.toggleFilter("active");
		await tick();
		expect(tooltipFor(funnel())).toBe("Filter projects");
		appStore.toggleFilter("dirty");
		appStore.toggleFilter("invalid");
		await tick();
		expect(tooltipFor(funnel())).toBe("Filter projects (2 on)");
		expect(funnel().parentElement).toHaveClass("filtering");
	});
});

describe("TitleBar — Active terminals toggle (v3.22)", () => {
	const toggle = () => screen.getByRole("button", { name: "Active terminals only" });

	it("is a separate toggle button with a constant name and aria-pressed", async () => {
		render(TitleBar);
		expect(toggle()).toHaveAttribute("aria-pressed", "false");
		expect(toggle()).not.toHaveAttribute("aria-haspopup");
		await fireEvent.click(toggle());
		expect(appStore.sidebarFilters.active).toBe(true);
		expect(toggle()).toHaveAttribute("aria-pressed", "true");
		expect(toggle().parentElement).toHaveClass("pressed");
		await fireEvent.click(toggle());
		expect(appStore.sidebarFilters.active).toBe(false);
		expect(toggle().parentElement).not.toHaveClass("pressed");
	});

	it("tooltip states the action; the funnel stays unmarked while only this filter is on", async () => {
		render(TitleBar);
		expect(tooltipFor(toggle())).toBe("Show only projects with open terminals (Alt+Shift+A)");
		await fireEvent.click(toggle());
		expect(tooltipFor(toggle())).toBe("Show all projects (Alt+Shift+A)");
		expect(screen.getByRole("button", { name: "Filter projects" }).parentElement).not.toHaveClass("filtering");
	});
});

describe("TitleBar — project search focus (v3.6, Ctrl+F)", () => {
	it("does not autofocus the search field on mount", async () => {
		render(TitleBar);
		await tick();

		expect(document.activeElement).not.toBe(screen.getByPlaceholderText("Search projects…"));
	});

	it("focuses the search field and selects its current query when appStore.focusSearch() runs", async () => {
		appStore.search = "term";
		render(TitleBar);
		const input = screen.getByPlaceholderText("Search projects…") as HTMLInputElement;

		appStore.focusSearch();
		await waitFor(() => expect(document.activeElement).toBe(input));

		expect(input.selectionStart).toBe(0);
		expect(input.selectionEnd).toBe("term".length);
	});
});

describe("TitleBar — search clear control (design v3.7)", () => {
	it("no clear button while the query is empty and the filter is off", () => {
		render(TitleBar);
		expect(screen.queryByRole("button", { name: /^Clear/ })).toBeNull();
	});

	it("a whitespace-only query is not clearable — it filters nothing (Sidebar trims it)", () => {
		appStore.search = "   ";
		render(TitleBar);

		expect(screen.queryByRole("button", { name: /^Clear/ })).toBeNull();
	});

	it("shows 'Clear search' when only a query is set", async () => {
		appStore.search = "term";
		render(TitleBar);

		const button = screen.getByRole("button", { name: "Clear search" });
		await fireEvent.click(button);

		expect(appStore.search).toBe("");
		expect(appStore.sidebarFilters.active).toBe(false);
	});

	it("shows 'Clear filters' when only the active-only filter is on", async () => {
		appStore.sidebarFilters.active = true;
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));

		expect(appStore.sidebarFilters.active).toBe(false);
		expect(appStore.search).toBe("");
	});

	it("shows 'Clear search and filters' when both are set, and clears both (user's explicit choice)", async () => {
		appStore.search = "term";
		appStore.sidebarFilters.active = true;
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));

		expect(appStore.search).toBe("");
		expect(appStore.sidebarFilters.active).toBe(false);
	});

	it("returns focus to the field after clearing, so typing replaces the old query", async () => {
		appStore.search = "term";
		render(TitleBar);
		const input = screen.getByPlaceholderText("Search projects…");

		await fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

		expect(document.activeElement).toBe(input);
	});

	it("Escape in the field is the same action as clicking the clear button", async () => {
		appStore.search = "term";
		appStore.sidebarFilters.active = true;
		render(TitleBar);

		await fireEvent.keyDown(screen.getByPlaceholderText("Search projects…"), { key: "Escape" });

		expect(appStore.search).toBe("");
		expect(appStore.sidebarFilters.active).toBe(false);
	});

	it("Escape with nothing clearable is not intercepted (must not steal the key from the app)", async () => {
		render(TitleBar);
		const input = screen.getByPlaceholderText("Search projects…");

		const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
		input.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(false);
	});
});

describe("TitleBar — Settings trigger (relocated from Sidebar.svelte, v2.8)", () => {
	it("does not render the Settings modal until opened", () => {
		render(TitleBar);

		expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
	});

	it("clicking the Settings button opens the Settings modal", async () => {
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "Settings" }));

		expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
	});
});

describe("TitleBar — Remote on", () => {
	it("opens Settings at Remote access", async () => {
		remoteStore.status = { ...remoteStore.status, enabled: true };
		try {
			render(TitleBar);
			await fireEvent.click(screen.getByRole("button", { name: /^Remote access is on/ }));
			expect(screen.getByRole("tab", { name: "Remote access" })).toHaveAttribute("aria-selected", "true");
		} finally {
			remoteStore.status = { ...remoteStore.status, enabled: false };
		}
	});
});

describe("TitleBar — Add project trigger", () => {
	it("clicking '+ Add project' opens the project form modal", async () => {
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "+ Add project" }));

		expect(screen.getByRole("dialog", { name: "Add project" })).toBeInTheDocument();
	});
});

describe("TitleBar — not-ready state", () => {
	it("hides search, sidebar-toggle, settings and add-project before the store is ready, but keeps window controls", () => {
		appStore.ready = false;
		render(TitleBar);

		expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
		expect(screen.queryByRole("button", { name: "+ Add project" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Sidebar" })).toBeNull();
		expect(screen.queryByPlaceholderText("Search projects…")).toBeNull();

		expect(screen.getByRole("button", { name: "Minimize" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Maximize" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
	});
});

// Regression: with `decorations: false` (ADR-0013) the window was completely
// unmovable — dragging the Title Bar did nothing, while double-clicking it
// still toggled maximize. Root cause was NOT the markup below the DOM but this
// capability file: ADR-0013 originally withheld `core:window:allow-start-dragging`
// on the (false) premise that `data-tauri-drag-region` is handled by wry at the
// webview level and so bypasses the permission pipeline.
//
// Tauri's injected drag script (tauri/src/window/scripts/drag.js) actually does:
//     const cmd = e.detail === 2 ? 'internal_toggle_maximize' : 'start_dragging'
//     window.__TAURI_INTERNALS__.invoke('plugin:window|' + cmd)
// — the attribute only decides *whether* to invoke; the invoke is an ordinary
// IPC command subject to capabilities. Double-click masked the bug because
// `internal_toggle_maximize` is the one state-changing command already inside
// `core:window:default`.
//
// This asserts on the capability file itself rather than the component: the
// gesture (`data-tauri-drag-region` → wry → GTK) is below the DOM and cannot be
// exercised in jsdom (docs/qa/test-plan.md §5.1 step 6 owns the manual half).
// The *permission contract* it depends on is plain JSON and fully testable —
// which is the half that actually broke.
describe("Window chrome capabilities (ADR-0013) — regression: window unmovable", () => {
	it("grants start-dragging, without which data-tauri-drag-region silently cannot move the window", () => {
		expect(capabilities.permissions).toContain("core:window:allow-start-dragging");
	});

	it("grants every window-control command the Title Bar and resize handles invoke", () => {
		expect(capabilities.permissions).toEqual(
			expect.arrayContaining([
				"core:window:allow-minimize",
				"core:window:allow-toggle-maximize",
				"core:window:allow-close",
				"core:window:allow-start-resize-dragging",
			]),
		);
	});
});

describe("TitleBar — shortcut tooltips and filter indicator (v3.10)", () => {
	it("shows the current sidebar.toggle / sidebar.search bindings in tooltips", () => {
		render(TitleBar);
		expect(tooltipFor(screen.getByRole("button", { name: "Sidebar" }))).toBe("Hide sidebar (Ctrl+B)");
		// The search field deliberately has no tooltip: it would cover the first
		// dropdown result (review M1); the placeholder names it instead.
		expect(tooltipFor(screen.getByLabelText("Search projects"))).toBeNull();
	});

	it("shows the sidebar.toggleActive binding on the Active-terminals toggle", async () => {
		render(TitleBar);
		const button = screen.getByRole("button", { name: "Active terminals only" });
		expect(tooltipFor(button)).toBe("Show only projects with open terminals (Alt+Shift+A)");
		await fireEvent.click(button);
		expect(tooltipFor(button)).toBe("Show all projects (Alt+Shift+A)");
	});

	it("follows a rebound shortcut and drops the suffix when unbound", () => {
		const original = settingsStore.keybindings;
		settingsStore.keybindings = { ...original, "sidebar.toggle": "Ctrl+Shift+B", "sidebar.search": "" };
		try {
			render(TitleBar);
			expect(tooltipFor(screen.getByRole("button", { name: "Sidebar" }))).toBe("Hide sidebar (Ctrl+Shift+B)");
		} finally {
			settingsStore.keybindings = original;
		}
	});

	it("marks the filter button wrapper only while a menu filter is on", async () => {
		render(TitleBar);
		const wrap = () => screen.getByRole("button", { name: "Filter projects" }).parentElement!;
		expect(wrap()).not.toHaveClass("filtering");
		appStore.sidebarFilters.dirty = true;
		await tick();
		expect(wrap()).toHaveClass("filtering");
	});
});

describe("TitleBar — search result count (v3.13)", () => {
	const entry = (id: string, name: string): SidebarEntryDto => ({
		type: "project",
		id,
		name,
		path: `/${name}`,
		setupCommands: [],
		notes: "",
	});

	beforeEach(() => {
		appStore.entries = [entry("a", "alpha"), entry("b", "alphabet"), entry("c", "beta")];
		terminalStore.tabs = [];
		terminalStore.activeTabId = null;
	});

	const count = () => document.querySelector(".search-count");

	it("is absent while the query is empty or whitespace-only", async () => {
		render(TitleBar);
		expect(count()).toBeNull();
		appStore.search = "   ";
		await tick();
		expect(count()).toBeNull();
	});

	it("shows matches/total and a spoken form while a query is typed", async () => {
		render(TitleBar);
		appStore.search = "alpha";
		await tick();
		expect(count()).toHaveTextContent("2/3");
		expect(screen.getByRole("status")).toHaveTextContent("2 of 3 projects");
	});

	it("shows 0/total when nothing matches", async () => {
		render(TitleBar);
		appStore.search = "zzz";
		await tick();
		expect(count()).toHaveTextContent("0/3");
	});

	it("counts with the active-only filter applied, like the sidebar list", async () => {
		terminalStore.openTab("a", "alpha", "/alpha");
		render(TitleBar);
		appStore.search = "alpha";
		appStore.sidebarFilters.active = true;
		await tick();
		expect(count()).toHaveTextContent("1/3");
	});
});

describe("TitleBar — Add project at narrow widths (v3.15)", () => {
	it("keeps the full accessible name and a tooltip; the words are a separate span the CSS can collapse", () => {
		render(TitleBar);
		const btn = screen.getByRole("button", { name: "+ Add project" });
		expect(tooltipFor(btn)).toBe("Add project");
		expect(btn.querySelector(".add-label")).toHaveTextContent("Add project");
	});
});

describe("TitleBar — tools cluster follows the sidebar side (v3.16)", () => {
	it("marks the bar tools-left only while the sidebar is on the left", async () => {
		const original = settingsStore.sidebarPosition;
		try {
			settingsStore.sidebarPosition = "right";
			const { container } = render(TitleBar);
			const bar = container.querySelector("header")!;
			expect(bar).not.toHaveClass("tools-left");
			settingsStore.sidebarPosition = "left";
			await tick();
			expect(bar).toHaveClass("tools-left");
		} finally {
			settingsStore.sidebarPosition = original;
		}
	});
});

describe("TitleBar — icon buttons have tooltips (v3.17)", () => {
	it("gives Settings, Minimize, Maximize and Close a tooltip matching their label", () => {
		render(TitleBar);
		for (const name of ["Settings", "Minimize", "Maximize", "Close"]) {
			expect(tooltipFor(screen.getByRole("button", { name }))).toBe(name);
		}
	});
});

describe("TitleBar — search results dropdown (design v3.19)", () => {
	const proj = (id: string, name: string, path: string) =>
		({ type: "project", id, name, path }) as unknown as SidebarEntryDto;

	function load() {
		appStore.finishLoading([
			proj("1", "alpha-api", "/code/alpha-api"),
			proj("2", "beta", "/code/beta"),
			proj("3", "alphabet", "/code/alphabet"),
		]);
	}

	it("opens on typing, lists matches, and Enter opens the top result", async () => {
		load();
		const onOpen = vi.fn();
		render(TitleBar, { onOpenProject: onOpen });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "alpha" } });

		expect(screen.getAllByRole("option")).toHaveLength(2);
		await fireEvent.keyDown(input, { key: "Enter" });
		expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));
	});

	it("Enter moves keyboard focus into the active terminal pane (v3.21)", async () => {
		load();
		__resetTerminalRegistryForTests();
		const { tab } = terminalStore.openOrSwitchToTab("1", "alpha-api", "/code/alpha-api");
		const focus = vi.fn();
		registerTerminalHandle(tab.focusedPaneId, { term: { focus } } as unknown as TerminalHandle);
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "alpha" } });
		await fireEvent.keyDown(input, { key: "Enter" });
		expect(focus).toHaveBeenCalled();
	});

	it("matches the query case-insensitively (v3.21)", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "ALPHA" } });
		expect(screen.getAllByRole("option")).toHaveLength(2);
	});

	it("ArrowDown moves the active option; clicking an option opens it", async () => {
		load();
		const onOpen = vi.fn();
		render(TitleBar, { onOpenProject: onOpen });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "alpha" } });
		await fireEvent.keyDown(input, { key: "ArrowDown" });
		await fireEvent.keyDown(input, { key: "ArrowDown" });
		expect(screen.getAllByRole("option")[1].getAttribute("aria-selected")).toBe("true");
		await fireEvent.click(screen.getAllByRole("option")[1]);
		expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "3" }));
	});

	it("first Escape closes the list, second Escape clears the search", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "beta" } });
		expect(screen.queryByRole("listbox")).not.toBeNull();

		await fireEvent.keyDown(input, { key: "Escape" });
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(appStore.search).toBe("beta");

		await fireEvent.keyDown(input, { key: "Escape" });
		expect(appStore.search).toBe("");
	});

	it("shows an empty-state row when nothing matches and no list for an empty query", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		expect(screen.queryByRole("listbox")).toBeNull();
		await fireEvent.input(input, { target: { value: "zzz" } });
		expect(screen.getByText("No matching projects.")).toBeTruthy();
	});
	it("retyping the query that was dismissed re-opens the list (review M2)", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "alpha" } });
		await fireEvent.keyDown(input, { key: "Escape" });
		expect(screen.queryByRole("listbox")).toBeNull();

		await fireEvent.input(input, { target: { value: "alph" } });
		expect(screen.queryByRole("listbox")).not.toBeNull();
		await fireEvent.input(input, { target: { value: "alpha" } });
		expect(screen.queryByRole("listbox")).not.toBeNull();
	});

	it("choosing a result closes the list and the same query re-opens it later", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "beta" } });
		await fireEvent.keyDown(input, { key: "Enter" });
		expect(screen.queryByRole("listbox")).toBeNull();
		await fireEvent.input(input, { target: { value: "bet" } });
		await fireEvent.input(input, { target: { value: "beta" } });
		expect(screen.queryByRole("listbox")).not.toBeNull();
	});

	it("ArrowUp from nothing wraps to the last option", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "alpha" } });
		await fireEvent.keyDown(input, { key: "ArrowUp" });
		const opts = screen.getAllByRole("option");
		expect(opts[opts.length - 1].getAttribute("aria-selected")).toBe("true");
		expect(input.getAttribute("aria-activedescendant")).toBe(opts[opts.length - 1].id);
	});

	it("blur closes the list", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "alpha" } });
		expect(input.getAttribute("aria-expanded")).toBe("true");
		await fireEvent.blur(input);
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(input.getAttribute("aria-expanded")).toBe("false");
	});

	it("an active filter narrows the dropdown like the sidebar list", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		appStore.invalidProjectIds = new Set(["3"]);
		appStore.sidebarFilters.invalid = true;
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "alpha" } });
		const opts = screen.getAllByRole("option");
		expect(opts).toHaveLength(1);
		expect(opts[0].textContent).toContain("alphabet");
		appStore.clearFilters();
		appStore.invalidProjectIds = new Set();
	});

	it("caps the list at 8 and notes the overflow outside the listbox", async () => {
		appStore.finishLoading(Array.from({ length: 11 }, (_, i) => proj(String(i), `proj-${i}`, `/p/${i}`)));
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "proj" } });
		expect(screen.getAllByRole("option")).toHaveLength(8);
		const more = screen.getByText("+3 more");
		expect(more.closest('[role="listbox"]')).toBeNull();
	});

	it("keeps only options inside the listbox (empty state is outside it)", async () => {
		load();
		render(TitleBar, { onOpenProject: vi.fn() });
		const input = screen.getByRole("combobox", { name: "Search projects" });
		await fireEvent.focus(input);
		await fireEvent.input(input, { target: { value: "zzz" } });
		const lb = screen.getByRole("listbox");
		expect(lb.children).toHaveLength(0);
		expect(screen.getByText("No matching projects.").closest('[role="listbox"]')).toBeNull();
	});

});
