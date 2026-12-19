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
import type { SidebarEntryDto } from "$lib/api";
import { settingsStore } from "$lib/stores/settings.svelte";
import { terminalStore } from "$lib/stores/terminal.svelte";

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
	appStore.sidebarFilter = "all";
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

describe("TitleBar — sidebar active-only filter (v3.5)", () => {
	it("toggles appStore.sidebarFilter and aria-pressed with a constant name (v3.11)", async () => {
		render(TitleBar);
		const btn = () => screen.getByRole("button", { name: "Active projects only" });
		expect(btn()).toHaveAttribute("aria-pressed", "false");

		await fireEvent.click(btn());
		expect(appStore.sidebarFilter).toBe("active");
		expect(btn()).toHaveAttribute("aria-pressed", "true");
		expect(tooltipFor(btn())).toBe("Show all projects");

		await fireEvent.click(btn());
		expect(appStore.sidebarFilter).toBe("all");
		expect(btn()).toHaveAttribute("aria-pressed", "false");
		expect(tooltipFor(btn())).toBe("Show only active projects");
	});

	it("groups the search, sidebar toggle and filter as 'Sidebar tools' (v3.11)", () => {
		render(TitleBar);
		const group = screen.getByRole("group", { name: "Sidebar tools" });
		expect(group).toContainElement(screen.getByLabelText("Search projects"));
		expect(group).toContainElement(screen.getByRole("button", { name: "Sidebar" }));
		expect(group).toContainElement(screen.getByRole("button", { name: "Active projects only" }));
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
		expect(appStore.sidebarFilter).toBe("all");
	});

	it("shows 'Clear filter' when only the active-only filter is on", async () => {
		appStore.sidebarFilter = "active";
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));

		expect(appStore.sidebarFilter).toBe("all");
		expect(appStore.search).toBe("");
	});

	it("shows 'Clear search and filter' when both are set, and clears both (user's explicit choice)", async () => {
		appStore.search = "term";
		appStore.sidebarFilter = "active";
		render(TitleBar);

		await fireEvent.click(screen.getByRole("button", { name: "Clear search and filter" }));

		expect(appStore.search).toBe("");
		expect(appStore.sidebarFilter).toBe("all");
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
		appStore.sidebarFilter = "active";
		render(TitleBar);

		await fireEvent.keyDown(screen.getByPlaceholderText("Search projects…"), { key: "Escape" });

		expect(appStore.search).toBe("");
		expect(appStore.sidebarFilter).toBe("all");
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
		expect(tooltipFor(screen.getByLabelText("Search projects"))).toBe("Search projects (Ctrl+F)");
	});

	it("follows a rebound shortcut and drops the suffix when unbound", () => {
		const original = settingsStore.keybindings;
		settingsStore.keybindings = { ...original, "sidebar.toggle": "Ctrl+Shift+B", "sidebar.search": "" };
		try {
			render(TitleBar);
			expect(tooltipFor(screen.getByRole("button", { name: "Sidebar" }))).toBe("Hide sidebar (Ctrl+Shift+B)");
			expect(tooltipFor(screen.getByLabelText("Search projects"))).toBe("Search projects");
		} finally {
			settingsStore.keybindings = original;
		}
	});

	it("marks the filter button wrapper only while the active-only filter is on", async () => {
		render(TitleBar);
		const wrap = () => screen.getByRole("button", { name: "Active projects only" }).parentElement!;
		expect(wrap()).not.toHaveClass("filtering");
		appStore.sidebarFilter = "active";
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
		appStore.sidebarFilter = "active";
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
