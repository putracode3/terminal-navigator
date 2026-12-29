import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { tick } from "svelte";

const deleteProjectMock = vi.fn();
const pathExistsMock = vi.fn();
const getGitDirtyMock = vi.fn();
const runningCommandsMock = vi.fn().mockResolvedValue([]);
const closeTerminalMock = vi.fn();
const mergeProjectsMock = vi.fn();
const moveProjectMock = vi.fn();
const reorderFolderMock = vi.fn();
const renameFolderMock = vi.fn();
const listSidebarEntriesMock = vi.fn();
// FR-18 (v3.7): the resize handle persists through settingsStore.setSidebarWidth,
// which calls saveSettings — mocked here like every other IPC in this file.
const saveSettingsMock = vi.fn();
vi.mock("$lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("$lib/api")>();
	return {
		...actual,
		deleteProject: (...args: unknown[]) => deleteProjectMock(...args),
		pathExists: (...args: unknown[]) => pathExistsMock(...args),
		getGitDirty: (...args: unknown[]) => getGitDirtyMock(...args),
		closeTerminal: (...args: unknown[]) => closeTerminalMock(...args),
		runningCommands: (...args: unknown[]) => runningCommandsMock(...args),
		mergeProjects: (...args: unknown[]) => mergeProjectsMock(...args),
		moveProject: (...args: unknown[]) => moveProjectMock(...args),
		reorderFolder: (...args: unknown[]) => reorderFolderMock(...args),
		renameFolder: (...args: unknown[]) => renameFolderMock(...args),
		listSidebarEntries: (...args: unknown[]) => listSidebarEntriesMock(...args),
		saveSettings: (...args: unknown[]) => saveSettingsMock(...args),
	};
});

import Sidebar from "./Sidebar.svelte";
import { closeGuard } from "$lib/stores/close-guard.svelte";
import ProjectStatus from "./ProjectStatus.svelte";
import { appStore } from "$lib/stores/app.svelte";
import { terminalStore } from "$lib/stores/terminal.svelte";
import {
	settingsStore,
	SIDEBAR_WIDTH_DEFAULT,
	SIDEBAR_WIDTH_MAX,
	SIDEBAR_WIDTH_MIN,
} from "$lib/stores/settings.svelte";
import type { ProjectDto, SidebarEntryDto } from "$lib/api";

/** The path/git status the Sidebar reads lives in the renderless ProjectStatus
 *  (mounted by the page shell in the app), so tests mount both. */
function renderSidebar(props: { onOpenProject: (p: ProjectDto) => void; onForceNewTab: (p: ProjectDto) => void }) {
	render(ProjectStatus);
	return render(Sidebar, props);
}

function projectEntry(overrides: Partial<ProjectDto> = {}): SidebarEntryDto {
	return { type: "project", id: "a", name: "demo", path: "/tmp/demo", setupCommands: [], notes: "", ...overrides };
}

function folderEntry(id: string, name: string, members: ProjectDto[]): SidebarEntryDto {
	return { type: "folder", id, name, members };
}

function project(overrides: Partial<ProjectDto> = {}): ProjectDto {
	return { id: "a", name: "demo", path: "/tmp/demo", setupCommands: [], notes: "", ...overrides };
}

const flush = () => new Promise((r) => setTimeout(r, 10));

// jsdom has no real DragEvent implementation — dispatching a plain Event
// with `clientY` assigned directly survives intact, unlike
// `fireEvent.dragOver(el, { clientY })`, which silently drops it (see
// SidebarProjectListItem.test.ts's own note on this jsdom limitation).
function dragOverAt(el: HTMLElement, clientY: number) {
	const event = new Event("dragover", { bubbles: true, cancelable: true });
	Object.assign(event, { clientY });
	el.dispatchEvent(event);
}

function stubRect(el: HTMLElement, top: number, height: number) {
	vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
		top,
		height,
		bottom: top + height,
		left: 0,
		right: 100,
		width: 100,
		x: 0,
		y: top,
		toJSON() {},
	} as DOMRect);
}

beforeEach(() => {
	deleteProjectMock.mockReset();
	pathExistsMock.mockReset();
	closeTerminalMock.mockReset();
	mergeProjectsMock.mockReset();
	moveProjectMock.mockReset();
	reorderFolderMock.mockReset();
	renameFolderMock.mockReset();
	listSidebarEntriesMock.mockReset();
	saveSettingsMock.mockReset();
	saveSettingsMock.mockResolvedValue(undefined);
	closeTerminalMock.mockResolvedValue(undefined);
	deleteProjectMock.mockResolvedValue(undefined);
	pathExistsMock.mockResolvedValue(true);
	getGitDirtyMock.mockReset();
	getGitDirtyMock.mockResolvedValue(false);
	appStore.invalidProjectIds = new Set();
	appStore.dirtyProjectIds = new Set();
	appStore.entries = [];
	appStore.sidebarHidden = false;
	appStore.clearFilters();
	appStore.sidebarDrag = null;
	settingsStore.sidebarWidth = SIDEBAR_WIDTH_DEFAULT;
	settingsStore.sidebarPosition = "left";
	terminalStore.tabs = [];
	terminalStore.activeTabId = null;
});

// v2.8: show/hide toggle and Settings trigger moved to TitleBar.svelte — see
// TitleBar.test.ts. Export/Import moved to SettingsModal.svelte's Data group
// — see SettingsModal.test.ts.

describe("Sidebar — invalid path indicator (FR-01 edge case)", () => {
	it("marks a project invalid when its path no longer exists, and clicking shows a message instead of opening it", async () => {
		pathExistsMock.mockImplementation(async (path: string) => path !== "/gone");
		appStore.entries = [projectEntry({ id: "a", name: "gone-project", path: "/gone" })];
		const onOpenProject = vi.fn();
		renderSidebar({ onOpenProject, onForceNewTab: vi.fn() });

		const row = await screen.findByText("gone-project");
		await fireEvent.click(row);

		expect(onOpenProject).not.toHaveBeenCalled();
		expect(await screen.findByText(/no longer exists on disk/i)).toBeInTheDocument();
	});

	it("does not mark a project invalid when its path exists", async () => {
		pathExistsMock.mockResolvedValue(true);
		appStore.entries = [projectEntry({ id: "a", name: "healthy-project", path: "/ok" })];
		const onOpenProject = vi.fn();
		renderSidebar({ onOpenProject, onForceNewTab: vi.fn() });

		const row = await screen.findByText("healthy-project");
		await fireEvent.click(row);

		expect(onOpenProject).toHaveBeenCalledOnce();
	});
});

describe("Sidebar — active-only filter (v3.5)", () => {
	it("shows only projects with at least one open session", async () => {
		appStore.entries = [
			projectEntry({ id: "a", name: "alpha", path: "/alpha" }),
			projectEntry({ id: "b", name: "beta", path: "/beta" }),
		];
		terminalStore.openTab("a", "alpha", "/alpha");
		appStore.sidebarFilters.active = true;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		expect(await screen.findByText("alpha")).toBeInTheDocument();
		expect(screen.queryByText("beta")).toBeNull();
	});

	it("shows a dedicated empty message when nothing is running", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "alpha", path: "/alpha" })];
		appStore.sidebarFilters.active = true;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		expect(await screen.findByText("No active projects.")).toBeInTheDocument();
	});

	it("renders a flat list, setting folder grouping aside like search mode", async () => {
		appStore.entries = [
			folderEntry("folder-1", "My Folder", [
				project({ id: "a", name: "alpha" }),
				project({ id: "b", name: "beta" }),
			]),
		];
		terminalStore.openTab("a", "alpha", "/tmp/demo");
		appStore.sidebarFilters.active = true;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		expect(await screen.findByText("alpha")).toBeInTheDocument();
		expect(screen.queryByText("beta")).toBeNull();
		expect(screen.queryByText("My Folder")).toBeNull();
	});

	it("disables sidebar reorder/merge drop targets while filtering (visible order is not tree order)", async () => {
		appStore.entries = [
			projectEntry({ id: "a", name: "alpha", path: "/alpha" }),
			projectEntry({ id: "b", name: "beta", path: "/beta" }),
		];
		terminalStore.openTab("a", "alpha", "/alpha");
		terminalStore.openTab("b", "beta", "/beta");
		appStore.sidebarFilters.active = true;
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("project", "a");
		await flush();
		const targetRow = screen.getByText("beta").closest(".item") as HTMLElement;
		stubRect(targetRow, 0, 40);
		dragOverAt(targetRow, 20); // middle band would normally mean "merge"
		await fireEvent.drop(targetRow);
		await flush();

		expect(targetRow).not.toHaveClass("drop-merge");
		expect(mergeProjectsMock).not.toHaveBeenCalled();
		expect(moveProjectMock).not.toHaveBeenCalled();
	});
});

describe("Sidebar — delete project with open sessions (FR-08 v1.4 edge case)", () => {
	it("closes all of a project's open sessions before deleting it", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "busy-project", path: "/busy" })];
		const tab = terminalStore.openTab("a", "busy-project", "/busy");
		const paneId = (tab.root as { sessionId: string }).sessionId;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		const row = await screen.findByText("busy-project");
		await fireEvent.contextMenu(row);
		await fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
		await fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
		await flush();

		expect(closeTerminalMock).toHaveBeenCalledWith(paneId);
		expect(deleteProjectMock).toHaveBeenCalledWith("a");
		expect(terminalStore.tabs.find((t) => t.id === tab.id)).toBeUndefined();
	});

	it("closes every open session when a project has 2+ (grouped mode)", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "busy-project", path: "/busy" })];
		const tabA = terminalStore.openTab("a", "busy-project", "/busy");
		const tabB = terminalStore.openTab("a", "busy-project", "/busy");
		const paneA = (tabA.root as { sessionId: string }).sessionId;
		const paneB = (tabB.root as { sessionId: string }).sessionId;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		const row = await screen.findByText("busy-project");
		await fireEvent.contextMenu(row);
		await fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
		await fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
		await flush();

		expect(closeTerminalMock).toHaveBeenCalledWith(paneA);
		expect(closeTerminalMock).toHaveBeenCalledWith(paneB);
		expect(deleteProjectMock).toHaveBeenCalledWith("a");
	});

	it("deletes normally (no closeTerminal calls) when the project has no open sessions", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "idle-project", path: "/idle" })];

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		const row = await screen.findByText("idle-project");
		await fireEvent.contextMenu(row);
		await fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
		await fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
		await flush();

		expect(closeTerminalMock).not.toHaveBeenCalled();
		expect(deleteProjectMock).toHaveBeenCalledWith("a");
	});
});

// v2.8: export/import coverage relocated to SettingsModal.test.ts.

describe("Sidebar — FR-11 sidebar folder drag-drop", () => {
	it("dropping one project row onto another's merge band calls mergeProjects and refreshes the tree from the backend", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "alpha" }), projectEntry({ id: "b", name: "beta" })];
		mergeProjectsMock.mockResolvedValue({
			id: "folder-1",
			name: "beta",
			members: [project({ id: "b", name: "beta" }), project({ id: "a", name: "alpha" })],
		});
		const refreshed = [
			folderEntry("folder-1", "beta", [project({ id: "b", name: "beta" }), project({ id: "a", name: "alpha" })]),
		];
		listSidebarEntriesMock.mockResolvedValue(refreshed);
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("project", "a");
		await flush();
		const targetRow = screen.getByText("beta").closest(".item") as HTMLElement;
		stubRect(targetRow, 0, 40);
		dragOverAt(targetRow, 20); // middle band
		await fireEvent.drop(targetRow);
		await flush();

		expect(mergeProjectsMock).toHaveBeenCalledWith("a", "b");
		expect(listSidebarEntriesMock).toHaveBeenCalledOnce();
		expect(appStore.entries).toEqual(refreshed);
		expect(appStore.sidebarDrag).toBeNull();
	});

	it("dropping a project onto another's top reorder band calls moveProject with the top-level destination and that row's index", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "alpha" }), projectEntry({ id: "b", name: "beta" })];
		moveProjectMock.mockResolvedValue(undefined);
		listSidebarEntriesMock.mockResolvedValue(appStore.entries);
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("project", "b");
		await flush();
		const targetRow = screen.getByText("alpha").closest(".item") as HTMLElement;
		stubRect(targetRow, 0, 40);
		dragOverAt(targetRow, 5); // top band -> "before", alpha's own index (0)
		await fireEvent.drop(targetRow);
		await flush();

		expect(moveProjectMock).toHaveBeenCalledWith("b", { type: "topLevel" }, 0);
	});

	it("dropping a project onto another's bottom reorder band uses index + 1 ('after')", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "alpha" }), projectEntry({ id: "b", name: "beta" })];
		moveProjectMock.mockResolvedValue(undefined);
		listSidebarEntriesMock.mockResolvedValue(appStore.entries);
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("project", "b");
		await flush();
		const targetRow = screen.getByText("alpha").closest(".item") as HTMLElement;
		stubRect(targetRow, 0, 40);
		dragOverAt(targetRow, 35); // bottom band -> "after", alpha's index (0) + 1
		await fireEvent.drop(targetRow);
		await flush();

		expect(moveProjectMock).toHaveBeenCalledWith("b", { type: "topLevel" }, 1);
	});

	it("dropping a project onto a folder member's merge band joins that member's folder", async () => {
		appStore.entries = [
			projectEntry({ id: "outside", name: "outside-project" }),
			folderEntry("folder-1", "My Folder", [project({ id: "m1", name: "member-one" })]),
		];
		mergeProjectsMock.mockResolvedValue({ id: "folder-1", name: "My Folder", members: [] });
		listSidebarEntriesMock.mockResolvedValue(appStore.entries);
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("project", "outside");
		await flush();
		const memberRow = screen.getByText("member-one").closest(".item") as HTMLElement;
		stubRect(memberRow, 0, 40);
		dragOverAt(memberRow, 20);
		await fireEvent.drop(memberRow);
		await flush();

		expect(mergeProjectsMock).toHaveBeenCalledWith("outside", "m1");
	});

	it("dropping a project directly onto a folder header's merge band joins that folder", async () => {
		appStore.entries = [
			projectEntry({ id: "outside", name: "outside-project" }),
			folderEntry("folder-1", "My Folder", [project({ id: "m1", name: "member-one" })]),
		];
		mergeProjectsMock.mockResolvedValue({ id: "folder-1", name: "My Folder", members: [] });
		listSidebarEntriesMock.mockResolvedValue(appStore.entries);
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("project", "outside");
		await flush();
		const header = screen.getByRole("button", { name: "My Folder" }).closest(".header") as HTMLElement;
		stubRect(header, 0, 40);
		dragOverAt(header, 20);
		await fireEvent.drop(header);
		await flush();

		expect(mergeProjectsMock).toHaveBeenCalledWith("outside", "folder-1");
	});

	it("reordering a folder header (dropped on another top-level row's reorder band) calls reorderFolder, not moveProject", async () => {
		appStore.entries = [
			projectEntry({ id: "a", name: "alpha" }),
			folderEntry("folder-1", "My Folder", [project({ id: "m1" })]),
		];
		reorderFolderMock.mockResolvedValue(undefined);
		listSidebarEntriesMock.mockResolvedValue(appStore.entries);
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("folder", "folder-1");
		await flush();
		const targetRow = screen.getByText("alpha").closest(".item") as HTMLElement;
		stubRect(targetRow, 0, 40);
		dragOverAt(targetRow, 5); // top band -> "before", alpha's index (0)
		await fireEvent.drop(targetRow);
		await flush();

		expect(reorderFolderMock).toHaveBeenCalledWith("folder-1", 0);
		expect(moveProjectMock).not.toHaveBeenCalled();
	});

	it("dropping a project onto genuinely empty list space moves it back to top level, appended at the end", async () => {
		appStore.entries = [
			folderEntry("folder-1", "My Folder", [
				project({ id: "m1", name: "member-one" }),
				project({ id: "m2", name: "member-two" }),
			]),
		];
		moveProjectMock.mockResolvedValue(undefined);
		listSidebarEntriesMock.mockResolvedValue(appStore.entries);
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("project", "m1");
		await flush();
		const list = container.querySelector(".list") as HTMLElement;
		await fireEvent.dragOver(list);
		await fireEvent.drop(list);
		await flush();

		expect(moveProjectMock).toHaveBeenCalledWith("m1", { type: "topLevel" }, 1);
	});

	it("renaming a folder calls renameFolder with the committed name and refreshes the tree", async () => {
		appStore.entries = [folderEntry("folder-1", "Old Name", [project({ id: "m1" })])];
		renameFolderMock.mockResolvedValue("New Name");
		listSidebarEntriesMock.mockResolvedValue([folderEntry("folder-1", "New Name", [project({ id: "m1" })])]);
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		// components.md v3.7: rename is chosen from the folder's Menu (right-
		// click or ⋮), no longer a direct right-click gesture.
		await fireEvent.contextMenu(screen.getByText("Old Name").closest(".header") as HTMLElement);
		await fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
		const input = screen.getByLabelText("Rename Old Name");
		await fireEvent.input(input, { target: { value: "New Name" } });
		await fireEvent.keyDown(input, { key: "Enter" });
		await flush();

		expect(renameFolderMock).toHaveBeenCalledWith("folder-1", "New Name");
		expect(listSidebarEntriesMock).toHaveBeenCalledOnce();
	});

	// FR-11 "Add project here" (design v3.7): the folder's Menu opens the
	// Add Project modal with that folder fixed as the destination.
	it("choosing 'Add project here' opens the Add Project form stating that folder", async () => {
		appStore.entries = [folderEntry("folder-1", "My Folder", [project({ id: "m1" })])];
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		await fireEvent.click(screen.getByRole("button", { name: "More actions for My Folder" }));
		await fireEvent.click(screen.getByRole("menuitem", { name: "Add project here" }));
		await flush();

		expect(screen.getByRole("dialog", { name: "Add project" })).toBeInTheDocument();
		expect(screen.getByText(/Adding to/)).toHaveTextContent("Adding to My Folder");
	});

	it("'Add project here' does not also start a rename", async () => {
		appStore.entries = [folderEntry("folder-1", "My Folder", [project({ id: "m1" })])];
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		await fireEvent.click(screen.getByRole("button", { name: "More actions for My Folder" }));
		await fireEvent.click(screen.getByRole("menuitem", { name: "Add project here" }));
		await flush();

		expect(screen.queryByLabelText("Rename My Folder")).toBeNull();
	});

	it("closing the fixed-destination form clears the folder so the next Add is a plain one", async () => {
		appStore.entries = [folderEntry("folder-1", "My Folder", [project({ id: "m1" })])];
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		await fireEvent.click(screen.getByRole("button", { name: "More actions for My Folder" }));
		await fireEvent.click(screen.getByRole("menuitem", { name: "Add project here" }));
		await flush();
		await fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
		await flush();

		expect(screen.queryByRole("dialog", { name: "Add project" })).toBeNull();
		expect(screen.queryByText(/Adding to/)).toBeNull();
	});

	it("dropping a dragged item onto itself is a no-op (no backend call)", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "alpha" }), projectEntry({ id: "b", name: "beta" })];
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		appStore.startDraggingSidebarEntry("project", "a");
		await flush();
		const ownRow = screen.getByText("alpha").closest(".item") as HTMLElement;
		stubRect(ownRow, 0, 40);
		dragOverAt(ownRow, 20);
		await fireEvent.drop(ownRow);
		await flush();

		expect(mergeProjectsMock).not.toHaveBeenCalled();
		expect(moveProjectMock).not.toHaveBeenCalled();
	});
});

// Regression (2026-07-23): a sidebar error banner, once shown, never went
// away — it survived every subsequent successful operation and had no
// dismiss control, so a single transient failure left a permanent red line
// under the Export/Import row for the rest of the session. Root cause:
// `syncStatus` had a lifecycle helper (`flashStatus`, auto-clearing) but
// `syncError` was assigned raw at six catch sites with nothing owning its
// lifetime.
// v2.8: this banner is now exclusively for drag/rename/move failures —
// export/import's own status/error lifecycle moved to SettingsModal.test.ts
// along with the buttons that trigger it. The dismiss-timing behavior itself
// (auto-dismiss after 8s, immediate manual dismiss) is shared logic that
// both components implement independently; each gets its own coverage using
// whichever trigger is actually its own.
describe("Sidebar — transient error banner lifecycle (drag/rename/move failures)", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("can be dismissed immediately, without waiting out the timeout", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "alpha" }), projectEntry({ id: "b", name: "beta" })];
		moveProjectMock.mockRejectedValue({ kind: "invalid_input", message: "move failed" });
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		await vi.advanceTimersByTimeAsync(10);

		appStore.startDraggingSidebarEntry("project", "a");
		await vi.advanceTimersByTimeAsync(10);
		const targetRow = screen.getByText("beta").closest(".item") as HTMLElement;
		stubRect(targetRow, 0, 40);
		dragOverAt(targetRow, 2);
		await fireEvent.drop(targetRow);
		await vi.advanceTimersByTimeAsync(10);
		expect(screen.getByText("move failed")).toBeInTheDocument();

		await fireEvent.click(screen.getByRole("button", { name: "Dismiss error" }));

		expect(screen.queryByText("move failed")).toBeNull();
	});

	it("a failed folder drag-drop error also auto-dismisses (not just export/import)", async () => {
		appStore.entries = [projectEntry({ id: "a", name: "alpha" }), projectEntry({ id: "b", name: "beta" })];
		moveProjectMock.mockRejectedValue({ kind: "invalid_input", message: "move failed" });
		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		await vi.advanceTimersByTimeAsync(10);

		appStore.startDraggingSidebarEntry("project", "a");
		await vi.advanceTimersByTimeAsync(10);
		const targetRow = screen.getByText("beta").closest(".item") as HTMLElement;
		stubRect(targetRow, 0, 40);
		dragOverAt(targetRow, 2);
		await fireEvent.drop(targetRow);
		await vi.advanceTimersByTimeAsync(10);
		expect(screen.getByText("move failed")).toBeInTheDocument();

		await vi.advanceTimersByTimeAsync(8000);

		expect(screen.queryByText("move failed")).toBeNull();
	});
});

// FR-18 (design v3.7): the sidebar's user-resizable width. The handle is a
// `role="separator"` window splitter — a 1px line with a wider invisible hit
// area — with pointer drag, arrow-key steps, Home/End bounds, and
// double-click reset.
describe("Sidebar — FR-18 resize handle", () => {
	function stubSidebarRect(el: HTMLElement, left = 0, right = 260) {
		vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
			top: 0,
			height: 600,
			bottom: 600,
			left,
			right,
			width: right - left,
			x: left,
			y: 0,
			toJSON() {},
		} as DOMRect);
	}

	function pointer(type: string, clientX: number) {
		// A real PointerEvent (jsdom has one) rather than an Event with assigned
		// fields: the handler reads `button` and `pointerId`, so a plain Event
		// would arrive with `button === undefined` and be ignored as a
		// non-primary-button press.
		return new PointerEvent(type, { bubbles: true, cancelable: true, clientX, button: 0, pointerId: 1 });
	}

	it("renders a focusable vertical separator with the full aria-value trio", () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		expect(handle).toHaveAttribute("role", "separator");
		expect(handle).toHaveAttribute("aria-orientation", "vertical");
		expect(handle).toHaveAttribute("aria-valuenow", String(SIDEBAR_WIDTH_DEFAULT));
		expect(handle).toHaveAttribute("aria-valuemin", String(SIDEBAR_WIDTH_MIN));
		expect(handle).toHaveAttribute("aria-valuemax", String(SIDEBAR_WIDTH_MAX));
		expect(handle).toHaveAttribute("tabindex", "0");
	});

	it("reflects the persisted width in the sidebar's own inline width and aria-valuenow", () => {
		settingsStore.sidebarWidth = 320;
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		expect((container.querySelector(".sidebar") as HTMLElement).style.getPropertyValue("--sidebar-width")).toBe("320px");
		expect(container.querySelector(".resize-handle")).toHaveAttribute("aria-valuenow", "320");
	});

	it("caps the effective width at 50% of the window, never below the hard floor", async () => {
		const original = window.innerWidth;
		const setWindowWidth = (width: number) => {
			Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
			window.dispatchEvent(new Event("resize"));
		};
		try {
			setWindowWidth(600);
			settingsStore.sidebarWidth = 480;
			const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
			const handle = container.querySelector(".resize-handle") as HTMLElement;
			const aside = container.querySelector(".sidebar") as HTMLElement;

			// 50% of 600 = 300, so the rendered width is capped even though the
			// persisted setting is still 480.
			expect(handle).toHaveAttribute("aria-valuemax", "300");
			expect(aside.style.getPropertyValue("--sidebar-width")).toBe("300px");

			// 50% of 300 = 150, which is *below* the 180px minimum: the floor has
			// no window-width exception, so it wins and the terminal area takes
			// the squeeze.
			setWindowWidth(300);
			await tick();
			expect(handle).toHaveAttribute("aria-valuemax", String(SIDEBAR_WIDTH_MIN));
			expect(aside.style.getPropertyValue("--sidebar-width")).toBe(`${SIDEBAR_WIDTH_MIN}px`);

			// Neither cap touched the stored preference.
			expect(settingsStore.sidebarWidth).toBe(480);
		} finally {
			Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
			window.dispatchEvent(new Event("resize"));
		}
	});

	it("keyboard resize never persists the temporary window cap over the stored width", async () => {
		const original = window.innerWidth;
		try {
			Object.defineProperty(window, "innerWidth", { value: 600, configurable: true });
			settingsStore.sidebarWidth = 480;
			const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
			const handle = container.querySelector(".resize-handle") as HTMLElement;

			// The window can only show 300 of the stored 480 — End is the
			// *visible* max, so it must leave the stored width alone instead of
			// rewriting it down to the cap.
			await fireEvent.keyDown(handle, { key: "End" });
			await flush();
			expect(settingsStore.sidebarWidth).toBe(480);
			expect(saveSettingsMock).toHaveBeenLastCalledWith(expect.objectContaining({ sidebarWidth: 480 }));

			// Arrow steps likewise start from the stored width, not the cap.
			await fireEvent.keyDown(handle, { key: "ArrowLeft" });
			await flush();
			expect(settingsStore.sidebarWidth).toBe(480 - 16);
		} finally {
			Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
			window.dispatchEvent(new Event("resize"));
		}
	});

	it("End still jumps to the window cap when the stored width is below it", async () => {
		const original = window.innerWidth;
		try {
			Object.defineProperty(window, "innerWidth", { value: 600, configurable: true });
			settingsStore.sidebarWidth = 200;
			const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

			await fireEvent.keyDown(container.querySelector(".resize-handle") as HTMLElement, { key: "End" });
			await flush();

			expect(settingsStore.sidebarWidth).toBe(300);
		} finally {
			Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
			window.dispatchEvent(new Event("resize"));
		}
	});

	it("pointer drag previews the width live and persists only once, on pointerup", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		const sidebar = container.querySelector(".sidebar") as HTMLElement;
		stubSidebarRect(sidebar, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(pointer("pointerdown", 260));
		window.dispatchEvent(pointer("pointermove", 300));
		window.dispatchEvent(pointer("pointermove", 340));

		expect(settingsStore.sidebarWidth).toBe(340);
		expect(saveSettingsMock).not.toHaveBeenCalled();

		window.dispatchEvent(pointer("pointerup", 340));
		await flush();

		expect(saveSettingsMock).toHaveBeenCalledOnce();
		expect(saveSettingsMock).toHaveBeenLastCalledWith(expect.objectContaining({ sidebarWidth: 340 }));
	});

	it("drag clamps at both ends of the range", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(pointer("pointerdown", 260));
		window.dispatchEvent(pointer("pointermove", 5000));
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_MAX);
		window.dispatchEvent(pointer("pointermove", -5000));
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_MIN);
		window.dispatchEvent(pointer("pointerup", 0));
		await flush();
	});

	it("a drag that ends at the display cap does not lower a wider stored width", async () => {
		const original = window.innerWidth;
		try {
			Object.defineProperty(window, "innerWidth", { value: 600, configurable: true });
			settingsStore.sidebarWidth = 480;
			const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
			stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
			const handle = container.querySelector(".resize-handle") as HTMLElement;

			// The window can only show 300, so the drag's preview stops there —
			// it cannot express anything wider, so it is not evidence that the
			// user wants 300 instead of their stored 480.
			handle.dispatchEvent(pointer("pointerdown", 260));
			window.dispatchEvent(pointer("pointermove", 350));
			expect(settingsStore.sidebarWidth).toBe(300);
			window.dispatchEvent(pointer("pointerup", 350));
			await flush();

			expect(saveSettingsMock).toHaveBeenCalledOnce();
			expect(saveSettingsMock).toHaveBeenLastCalledWith(expect.objectContaining({ sidebarWidth: 480 }));
			expect(settingsStore.sidebarWidth).toBe(480);
		} finally {
			Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
			window.dispatchEvent(new Event("resize"));
		}
	});

	it("a drag that visibly ends below the cap still persists the smaller width", async () => {
		const original = window.innerWidth;
		try {
			Object.defineProperty(window, "innerWidth", { value: 600, configurable: true });
			settingsStore.sidebarWidth = 480;
			const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
			stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
			const handle = container.querySelector(".resize-handle") as HTMLElement;

			handle.dispatchEvent(pointer("pointerdown", 260));
			window.dispatchEvent(pointer("pointermove", 280));
			window.dispatchEvent(pointer("pointerup", 280));
			await flush();

			expect(saveSettingsMock).toHaveBeenCalledOnce();
			expect(saveSettingsMock).toHaveBeenLastCalledWith(expect.objectContaining({ sidebarWidth: 280 }));
		} finally {
			Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
			window.dispatchEvent(new Event("resize"));
		}
	});

	it("drag on a right-docked sidebar grows when the pointer moves left (the divider follows the cursor)", async () => {
		settingsStore.sidebarPosition = "right";
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		// Right-docked: sidebar occupies 740..1000 of a 1000px window.
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 740, 1000);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(pointer("pointerdown", 740));
		window.dispatchEvent(pointer("pointermove", 700));

		expect(settingsStore.sidebarWidth).toBe(300);
		window.dispatchEvent(pointer("pointerup", 700));
		await flush();
	});

	it("suppresses text selection and sets the col-resize cursor for the duration of the drag only", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(pointer("pointerdown", 260));
		expect(document.body.style.userSelect).toBe("none");
		expect(document.body.style.cursor).toBe("col-resize");
		// Canceling the pointerdown default would otherwise cost the handle the
		// focus a mousedown gives it — arrow keys must work straight after a click.
		expect(document.activeElement).toBe(handle);

		window.dispatchEvent(pointer("pointerup", 260));
		await flush();

		expect(document.body.style.userSelect).not.toBe("none");
		expect(document.body.style.cursor).not.toBe("col-resize");
	});

	it("a click that never moves is not a resize and persists nothing", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(pointer("pointerdown", 260));
		window.dispatchEvent(pointer("pointerup", 260));
		await flush();

		expect(saveSettingsMock).not.toHaveBeenCalled();
	});

	it("a double-click resets once, not once per pointerup pair plus the reset", async () => {
		settingsStore.sidebarWidth = 400;
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		// What a real double-click on the handle produces: two motionless
		// down/up pairs followed by the dblclick.
		handle.dispatchEvent(pointer("pointerdown", 260));
		window.dispatchEvent(pointer("pointerup", 260));
		handle.dispatchEvent(pointer("pointerdown", 260));
		window.dispatchEvent(pointer("pointerup", 260));
		await fireEvent.dblClick(handle);
		await flush();

		expect(saveSettingsMock).toHaveBeenCalledOnce();
		expect(saveSettingsMock).toHaveBeenLastCalledWith(
			expect.objectContaining({ sidebarWidth: SIDEBAR_WIDTH_DEFAULT }),
		);
	});

	it("ignores a non-primary button press", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 260, button: 2, pointerId: 1 }),
		);
		window.dispatchEvent(pointer("pointermove", 340));

		expect(document.body.style.cursor).not.toBe("col-resize");
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT);
	});

	it("pointercancel aborts the drag: no save, preview rolled back, body styles restored", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(pointer("pointerdown", 260));
		window.dispatchEvent(pointer("pointermove", 340));
		expect(settingsStore.sidebarWidth).toBe(340);

		window.dispatchEvent(pointer("pointercancel", 340));
		await flush();

		expect(saveSettingsMock).not.toHaveBeenCalled();
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT);
		expect(document.body.style.userSelect).not.toBe("none");
		expect(document.body.style.cursor).not.toBe("col-resize");

		// The drag really is over: a straggling pointerup saves nothing.
		window.dispatchEvent(pointer("pointerup", 340));
		await flush();
		expect(saveSettingsMock).not.toHaveBeenCalled();
	});

	it("a window blur mid-drag cleans up like pointercancel (the pointerup may never arrive)", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(pointer("pointerdown", 260));
		window.dispatchEvent(pointer("pointermove", 340));
		window.dispatchEvent(new Event("blur"));
		await flush();

		expect(saveSettingsMock).not.toHaveBeenCalled();
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT);
		expect(document.body.style.cursor).not.toBe("col-resize");
	});

	it("arrow keys step the width by --space-4 (16px), Shift by --space-16 (64px)", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		await fireEvent.keyDown(handle, { key: "ArrowRight" });
		await flush();
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT + 16);

		await fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
		await flush();
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT + 16 + 64);

		await fireEvent.keyDown(handle, { key: "ArrowLeft" });
		await flush();
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT + 64);
	});

	it("arrow keys are mirrored for a right-docked sidebar (left arrow grows it)", async () => {
		settingsStore.sidebarPosition = "right";
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		await fireEvent.keyDown(container.querySelector(".resize-handle") as HTMLElement, { key: "ArrowLeft" });
		await flush();

		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT + 16);
	});

	it("Home and End jump to the min and the effective max", async () => {
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		await fireEvent.keyDown(handle, { key: "End" });
		await flush();
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_MAX);

		await fireEvent.keyDown(handle, { key: "Home" });
		await flush();
		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_MIN);
	});

	it("double-click resets to the default width", async () => {
		settingsStore.sidebarWidth = 400;
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		await fireEvent.dblClick(container.querySelector(".resize-handle") as HTMLElement);
		await flush();

		expect(settingsStore.sidebarWidth).toBe(SIDEBAR_WIDTH_DEFAULT);
		expect(saveSettingsMock).toHaveBeenLastCalledWith(
			expect.objectContaining({ sidebarWidth: SIDEBAR_WIDTH_DEFAULT }),
		);
	});

	// "Not rendered while the sidebar is hidden" is structural, not behavioral:
	// the handle lives inside Sidebar.svelte itself, and +page.svelte only
	// renders that component inside `{#if !appStore.sidebarHidden}` — there is
	// no code path that could show a handle without a sidebar next to it.

	it("a failed drag-end save surfaces through the sidebar's error banner", async () => {
		saveSettingsMock.mockRejectedValueOnce({ kind: "io", message: "disk full" });
		const { container } = renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		stubSidebarRect(container.querySelector(".sidebar") as HTMLElement, 0, 260);
		const handle = container.querySelector(".resize-handle") as HTMLElement;

		handle.dispatchEvent(pointer("pointerdown", 260));
		window.dispatchEvent(pointer("pointermove", 300));
		window.dispatchEvent(pointer("pointerup", 300));
		await flush();

		expect(await screen.findByText("disk full")).toBeInTheDocument();
	});
});

describe("Sidebar — invalid-path and git-changes filters (v3.18)", () => {
	it("'Invalid path' keeps only projects whose folder is missing", async () => {
		pathExistsMock.mockImplementation(async (path: string) => path !== "/gone");
		appStore.entries = [
			projectEntry({ id: "a", name: "alpha", path: "/alpha" }),
			projectEntry({ id: "b", name: "gone-project", path: "/gone" }),
		];
		appStore.sidebarFilters.invalid = true;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		expect(await screen.findByText("gone-project")).toBeInTheDocument();
		expect(screen.queryByText("alpha")).toBeNull();
	});

	it("'Git changes' keeps only dirty projects, and probes git only while that filter is on", async () => {
		getGitDirtyMock.mockImplementation(async (path: string) => path === "/dirty");
		appStore.entries = [
			projectEntry({ id: "a", name: "clean-one", path: "/clean" }),
			projectEntry({ id: "b", name: "dirty-one", path: "/dirty" }),
		];

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		await flush();
		expect(getGitDirtyMock).not.toHaveBeenCalled();

		appStore.sidebarFilters.dirty = true;
		await flush();

		expect(await screen.findByText("dirty-one")).toBeInTheDocument();
		expect(screen.queryByText("clean-one")).toBeNull();
		expect(getGitDirtyMock).toHaveBeenCalledTimes(2);
	});

	it("treats an unknown (null) or failing probe as not dirty instead of aborting the pass", async () => {
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		getGitDirtyMock.mockImplementation(async (path: string) => {
			if (path === "/boom") throw new Error("ipc");
			if (path === "/unknown") return null;
			return true;
		});
		appStore.entries = [
			projectEntry({ id: "a", name: "boom", path: "/boom" }),
			projectEntry({ id: "b", name: "unknown", path: "/unknown" }),
			projectEntry({ id: "c", name: "really-dirty", path: "/dirty" }),
		];
		appStore.sidebarFilters.dirty = true;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		expect(await screen.findByText("really-dirty")).toBeInTheDocument();
		expect(screen.queryByText("boom")).toBeNull();
		expect(screen.queryByText("unknown")).toBeNull();
		errSpy.mockRestore();
	});

	it("filters combine with AND, and a refresh request re-runs the git pass", async () => {
		getGitDirtyMock.mockResolvedValue(true);
		appStore.entries = [
			projectEntry({ id: "a", name: "alpha", path: "/alpha" }),
			projectEntry({ id: "b", name: "beta", path: "/beta" }),
		];
		terminalStore.openTab("a", "alpha", "/alpha");
		appStore.sidebarFilters.active = true;
		appStore.sidebarFilters.dirty = true;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });

		expect(await screen.findByText("alpha")).toBeInTheDocument();
		expect(screen.queryByText("beta")).toBeNull();
		const calls = getGitDirtyMock.mock.calls.length;
		appStore.refreshDirty();
		await flush();
		expect(getGitDirtyMock.mock.calls.length).toBeGreaterThan(calls);
	});

	it("uses the generic empty message for combined filters, and 'Checking git status…' while probing", async () => {
		let release!: (v: boolean) => void;
		getGitDirtyMock.mockImplementation(() => new Promise<boolean>((r) => (release = r)));
		appStore.entries = [projectEntry({ id: "a", name: "alpha", path: "/alpha" })];
		appStore.sidebarFilters.dirty = true;

		renderSidebar({ onOpenProject: vi.fn(), onForceNewTab: vi.fn() });
		expect(await screen.findByText("Checking git status…")).toBeInTheDocument();

		release(false);
		expect(await screen.findByText("No projects match these filters.")).toBeInTheDocument();
	});
});

describe("closing with programs running (FR-27)", () => {
	beforeEach(() => {
		appStore.entries = [projectEntry({ id: "a", name: "demo", path: "/tmp/demo" })];
		terminalStore.tabs = [];
		closeTerminalMock.mockClear();
	});

	it("asks before the row's close button ends a session, about all its panes", async () => {
		const tab = terminalStore.openTab("a", "demo", "/tmp/demo");
		terminalStore.splitPane(tab.id, tab.focusedPaneId, "row", "/tmp/demo");
		runningCommandsMock.mockResolvedValueOnce(["vim"]);
		render(Sidebar, { props: { onOpenProject: vi.fn(), onForceNewTab: vi.fn() } });

		await fireEvent.click(screen.getByRole("button", { name: "Close demo terminal" }));
		await vi.waitFor(() => expect(closeGuard.question?.programs).toEqual(["vim"]));
		expect(runningCommandsMock.mock.lastCall![0]).toHaveLength(2);
		expect(terminalStore.tabs).toHaveLength(1);

		await closeGuard.answer(true);
		expect(closeTerminalMock).toHaveBeenCalledTimes(2);
		expect(terminalStore.tabs).toHaveLength(0);
	});

	it("says what deleting the project would stop", async () => {
		terminalStore.openTab("a", "demo", "/tmp/demo");
		runningCommandsMock.mockResolvedValueOnce(["node", "node"]);
		render(Sidebar, { props: { onOpenProject: vi.fn(), onForceNewTab: vi.fn() } });
		await fireEvent.click(screen.getByLabelText("More actions for demo"));
		await fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
		expect(await screen.findByText("node")).toBeInTheDocument();
		expect(screen.getByRole("dialog")).toHaveTextContent("Its terminals will be closed. Still running there: node.");
	});
});
