import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import SidebarProjectListItem from "./SidebarProjectListItem.svelte";
import type { ProjectDto } from "$lib/api";
import type { TabState } from "$lib/stores/terminal.svelte";

const project: ProjectDto = {
	id: "proj-1",
	name: "my-project",
	path: "/home/user/my-project",
	setupCommands: [],
	notes: "",
};

const flush = () => new Promise((r) => setTimeout(r, 10));

/** jsdom has no layout engine — `getBoundingClientRect` always returns
 * zeros, so FR-11's band-hit-testing needs a stubbed rect to exercise at
 * all (same limitation TerminalPane.test.ts's own comment notes for its
 * layout-dependent fit() behavior). */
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

function session(id: string, ordinal: number): TabState {
	return {
		id,
		projectId: project.id,
		projectName: project.name,
		root: { type: "leaf", sessionId: `${id}-pane`, cwd: project.path, status: "ready" },
		focusedPaneId: `${id}-pane`,
		sessionOrdinal: ordinal,
	};
}

function baseProps(overrides: Partial<Record<string, unknown>> = {}) {
	return {
		project,
		sessions: [] as TabState[],
		activeTabId: null,
		onOpen: vi.fn(),
		onForceNewTab: vi.fn(),
		onSwitchSession: vi.fn(),
		onCloseTerminal: vi.fn(),
		onCloseSession: vi.fn(),
		onEdit: vi.fn(),
		onDelete: vi.fn(),
		onDragStart: vi.fn(),
		onSessionDragStart: vi.fn(),
		onDragEnd: vi.fn(),
		...overrides,
	};
}

describe("SidebarProjectListItem — 0-session mode", () => {
	it("left-click calls onOpen", async () => {
		const onOpen = vi.fn();
		render(SidebarProjectListItem, baseProps({ onOpen }));

		await fireEvent.click(screen.getByText("my-project"));

		expect(onOpen).toHaveBeenCalledOnce();
	});

	it("left-click on an invalid project shows a message instead of calling onOpen", async () => {
		const onOpen = vi.fn();
		render(SidebarProjectListItem, baseProps({ onOpen, invalid: true }));

		await fireEvent.click(screen.getByText("my-project"));

		expect(onOpen).not.toHaveBeenCalled();
		expect(await screen.findByText(/no longer exists on disk/i)).toBeInTheDocument();
	});

	it("Menu has no 'Close terminal' item (nothing open to close)", async () => {
		render(SidebarProjectListItem, baseProps());

		await fireEvent.contextMenu(screen.getByText("my-project"));

		expect(screen.queryByRole("menuitem", { name: "Close terminal" })).toBeNull();
	});

	it("the row is draggable (spawn source)", () => {
		const { container } = render(SidebarProjectListItem, baseProps());
		expect(container.querySelector(".item")).toHaveAttribute("draggable", "true");
	});

	it("full path is exposed via aria-label; the tooltip copy is hidden from assistive tech", () => {
		const { container } = render(SidebarProjectListItem, baseProps());
		expect(container.querySelector(".item")).toHaveAttribute(
			"aria-label",
			"my-project, /home/user/my-project",
		);
		expect(container.querySelector(".path-tooltip")).toHaveAttribute("aria-hidden", "true");
		expect(container.querySelector(".path-tooltip")).toHaveTextContent("/home/user/my-project");
	});
});

describe("SidebarProjectListItem — 1-session mode", () => {
	it("left-click switches (calls onOpen, the switch-or-open callback) rather than opening a duplicate", async () => {
		const onOpen = vi.fn();
		render(SidebarProjectListItem, baseProps({ sessions: [session("tab-1", 1)], onOpen }));

		await fireEvent.click(screen.getByText("my-project"));

		expect(onOpen).toHaveBeenCalledOnce();
	});

	it("applies the active class when its one session is the active tab", () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sessions: [session("tab-1", 1)], activeTabId: "tab-1" }),
		);
		expect(container.querySelector(".item")).toHaveClass("active");
	});

	it("applies the open (not active) class when its one session isn't the active tab", () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sessions: [session("tab-1", 1)], activeTabId: "some-other-tab" }),
		);
		const el = container.querySelector(".item");
		expect(el).toHaveClass("open");
		expect(el).not.toHaveClass("active");
	});

	it("Menu includes 'Close terminal', and selecting it calls onCloseTerminal", async () => {
		const onCloseTerminal = vi.fn();
		render(SidebarProjectListItem, baseProps({ sessions: [session("tab-1", 1)], onCloseTerminal }));

		await fireEvent.contextMenu(screen.getByText("my-project"));
		await fireEvent.click(screen.getByRole("menuitem", { name: "Close terminal" }));

		expect(onCloseTerminal).toHaveBeenCalledOnce();
	});

	it("no sub-items render", () => {
		const { container } = render(SidebarProjectListItem, baseProps({ sessions: [session("tab-1", 1)] }));
		expect(container.querySelector(".sub-items")).toBeNull();
	});

});

describe("SidebarProjectListItem — active-row background tint (v3.5)", () => {
	it("applies has-session to a row with an open session", () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sessions: [session("tab-1", 1)], activeTabId: "tab-1" }),
		);
		expect(container.querySelector(".item")).toHaveClass("has-session");
	});

	it("applies has-session to a grouped row too (project-scope, not tab-scope)", () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sessions: [session("tab-1", 1), session("tab-2", 2)] }),
		);
		expect(container.querySelector(".item")).toHaveClass("has-session");
	});

	it("does not apply has-session to a 0-session row", () => {
		const { container } = render(SidebarProjectListItem, baseProps());
		expect(container.querySelector(".item")).not.toHaveClass("has-session");
	});
});

describe("SidebarProjectListItem — grouped (2+ session) mode (FR-08 v1.4)", () => {
	const sessions = [session("tab-1", 1), session("tab-2", 2)];

	it("left-click on the parent row is a no-op", async () => {
		const onOpen = vi.fn();
		render(SidebarProjectListItem, baseProps({ sessions, onOpen }));

		await fireEvent.click(screen.getByText("my-project"));

		expect(onOpen).not.toHaveBeenCalled();
	});

	it("the parent row is not draggable", () => {
		const { container } = render(SidebarProjectListItem, baseProps({ sessions }));
		expect(container.querySelector(".item")).toHaveAttribute("draggable", "false");
	});

	it("renders one Sidebar Session Sub-item per open session, labeled by stable ordinal", () => {
		render(SidebarProjectListItem, baseProps({ sessions }));

		expect(screen.getByText("Session 1")).toBeInTheDocument();
		expect(screen.getByText("Session 2")).toBeInTheDocument();
	});

	it("clicking a sub-item calls onSwitchSession with that session's tab id", async () => {
		const onSwitchSession = vi.fn();
		render(SidebarProjectListItem, baseProps({ sessions, onSwitchSession }));

		await fireEvent.click(screen.getByText("Session 2"));

		expect(onSwitchSession).toHaveBeenCalledWith("tab-2");
	});

	it("Menu has no 'Close terminal' item (closing is per sub-item, not project-scoped, when grouped)", async () => {
		render(SidebarProjectListItem, baseProps({ sessions }));

		await fireEvent.click(screen.getByRole("button", { name: "More actions for my-project" }));

		expect(screen.queryByRole("menuitem", { name: "Close terminal" })).toBeNull();
	});

	it("Menu's 'Open in new tab' still works (adds another session to the group)", async () => {
		const onForceNewTab = vi.fn();
		render(SidebarProjectListItem, baseProps({ sessions, onForceNewTab }));

		await fireEvent.click(screen.getByRole("button", { name: "More actions for my-project" }));
		await fireEvent.click(screen.getByRole("menuitem", { name: "Open in new tab" }));

		expect(onForceNewTab).toHaveBeenCalledOnce();
	});

	it("the grouped row is programmatically focusable (tabindex -1, still out of the Tab order) so its Menu can restore focus to it", async () => {
		vi.useFakeTimers();
		try {
			const { container } = render(SidebarProjectListItem, baseProps({ sessions }));
			const row = container.querySelector(".item") as HTMLElement;
			expect(row).toHaveAttribute("tabindex", "-1");

			await fireEvent.contextMenu(row);
			await vi.runAllTimersAsync();
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

			expect(document.activeElement).toBe(row);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("SidebarProjectListItem — Menu (right-click context + overflow anchored)", () => {
	it("right-click opens a context menu with Open in new tab / Edit / Delete", async () => {
		render(SidebarProjectListItem, baseProps());

		await fireEvent.contextMenu(screen.getByText("my-project"));

		expect(screen.getByRole("menuitem", { name: "Open in new tab" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
	});

	it("right-click does not itself call onOpen (no accidental left-click behavior)", async () => {
		const onOpen = vi.fn();
		render(SidebarProjectListItem, baseProps({ onOpen }));

		await fireEvent.contextMenu(screen.getByText("my-project"));

		expect(onOpen).not.toHaveBeenCalled();
	});

	it("the overflow '⋮' button opens the identical menu (anchored variant)", async () => {
		render(SidebarProjectListItem, baseProps());
		const trigger = screen.getByRole("button", { name: "More actions for my-project" });
		expect(trigger).toHaveAttribute("aria-expanded", "false");

		await fireEvent.click(trigger);

		expect(trigger).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByRole("menuitem", { name: "Open in new tab" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
	});

	it("Escape returns focus to the row — never to <body> (Menu's Escape rule, context variant)", async () => {
		vi.useFakeTimers();
		try {
			const { container } = render(SidebarProjectListItem, baseProps());
			const row = container.querySelector(".item") as HTMLElement;

			await fireEvent.contextMenu(row);
			// Menu attaches its window listeners one macrotask late (so the
			// opening click can't immediately close it) — flush that wait
			// deterministically instead of sleeping.
			await vi.runAllTimersAsync();
			expect(document.activeElement).not.toBe(row);

			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

			expect(document.activeElement).toBe(row);
		} finally {
			vi.useRealTimers();
		}
	});

	it("Escape returns focus to the ⋮ trigger (anchored variant)", async () => {
		vi.useFakeTimers();
		try {
			render(SidebarProjectListItem, baseProps());
			const trigger = screen.getByRole("button", { name: "More actions for my-project" });

			await fireEvent.click(trigger);
			await vi.runAllTimersAsync();
			expect(document.activeElement).not.toBe(trigger);

			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

			expect(document.activeElement).toBe(trigger);
		} finally {
			vi.useRealTimers();
		}
	});

	it("selecting 'Open in new tab' calls onForceNewTab, not onOpen", async () => {
		const onOpen = vi.fn();
		const onForceNewTab = vi.fn();
		render(SidebarProjectListItem, baseProps({ onOpen, onForceNewTab }));

		await fireEvent.contextMenu(screen.getByText("my-project"));
		await fireEvent.click(screen.getByRole("menuitem", { name: "Open in new tab" }));

		expect(onForceNewTab).toHaveBeenCalledOnce();
		expect(onOpen).not.toHaveBeenCalled();
	});

	it("selecting Edit/Delete from the menu calls the respective callback", async () => {
		const onEdit = vi.fn();
		render(SidebarProjectListItem, baseProps({ onEdit }));

		await fireEvent.contextMenu(screen.getByText("my-project"));
		await fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));

		expect(onEdit).toHaveBeenCalledOnce();
	});

	it("the overflow button click does not bubble into the row's own left-click handler", async () => {
		const onOpen = vi.fn();
		render(SidebarProjectListItem, baseProps({ onOpen }));

		await fireEvent.click(screen.getByRole("button", { name: "More actions for my-project" }));

		expect(onOpen).not.toHaveBeenCalled();
	});

	it("clicking outside closes an open menu", async () => {
		render(SidebarProjectListItem, baseProps());
		await fireEvent.contextMenu(screen.getByText("my-project"));
		await flush();

		const outside = document.createElement("div");
		document.body.appendChild(outside);
		await fireEvent.click(outside);

		expect(screen.queryByRole("menu")).toBeNull();
		document.body.removeChild(outside);
	});

	// FR-01 (amended): the "Home" entry can't be deleted — the backend
	// (project_store::delete) is the actual enforcement; this just confirms
	// the menu doesn't offer an action it would reject anyway.
	it("the Home entry's menu has no Delete option", async () => {
		const homeProject: ProjectDto = { ...project, name: "Home" };
		render(SidebarProjectListItem, baseProps({ project: homeProject }));

		await fireEvent.contextMenu(screen.getByText("Home"));

		expect(screen.getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
		expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
	});
});

describe("SidebarProjectListItem — FR-11 sidebar drop bands (reorder/merge, components.md Sidebar Folder)", () => {
	// jsdom has no real DragEvent implementation — @testing-library's
	// `fireEvent.dragOver(el, { clientY })` silently drops `clientY` (it
	// comes back `undefined` in the handler), so the band-hit-testing this
	// feature depends on can't be exercised through it. Dispatching a plain
	// `Event` with `clientY` assigned directly as an own property survives
	// intact, since the handler only ever reads `e.clientY`/`e.currentTarget`,
	// never anything DragEvent-specific like `dataTransfer`.
	function dragOverAt(row: HTMLElement, clientY: number) {
		const event = new Event("dragover", { bubbles: true, cancelable: true });
		Object.assign(event, { clientY });
		row.dispatchEvent(event);
	}

	it("shows no drop band when no sidebar drag is in progress", async () => {
		const { container } = render(SidebarProjectListItem, baseProps());
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);

		await dragOverAt(row, 20);

		expect(row).not.toHaveClass("drop-before");
		expect(row).not.toHaveClass("drop-merge");
		expect(row).not.toHaveClass("drop-after");
	});

	it("ignores itself as a drop target (dragging a row onto itself is a no-op)", async () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: project.id, sidebarDragKind: "project" }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);

		await dragOverAt(row, 20);

		expect(row).not.toHaveClass("drop-merge");
	});

	it("top ~25% band shows the 'before' reorder indicator", async () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: "other-project", sidebarDragKind: "project" }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);

		await dragOverAt(row, 5); // 5/40 = 12.5%

		expect(row).toHaveClass("drop-before");
	});

	it("middle ~50% band shows the merge indicator", async () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: "other-project", sidebarDragKind: "project" }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);

		await dragOverAt(row, 20); // 50%

		expect(row).toHaveClass("drop-merge");
	});

	it("bottom ~25% band shows the 'after' reorder indicator", async () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: "other-project", sidebarDragKind: "project" }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);

		await dragOverAt(row, 35); // 87.5%

		expect(row).toHaveClass("drop-after");
	});

	it("a dragged folder never shows the merge indicator — folders can't nest", async () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: "folder-1", sidebarDragKind: "folder" }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);

		await dragOverAt(row, 20);

		expect(row).not.toHaveClass("drop-merge");
	});

	it("a dragged folder still shows reorder bands on a project row (reordering a folder past a project is valid)", async () => {
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: "folder-1", sidebarDragKind: "folder" }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);

		await dragOverAt(row, 5);

		expect(row).toHaveClass("drop-before");
	});

	it("dropping in a valid band calls onSidebarDrop with that band and clears the indicator", async () => {
		const onSidebarDrop = vi.fn();
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: "other-project", sidebarDragKind: "project", onSidebarDrop }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);
		await dragOverAt(row, 20);

		await fireEvent.drop(row);

		expect(onSidebarDrop).toHaveBeenCalledWith("merge");
		expect(row).not.toHaveClass("drop-merge");
	});

	it("dropping a self-drag calls nothing (no-op, not even with an invalid band)", async () => {
		const onSidebarDrop = vi.fn();
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: project.id, sidebarDragKind: "project", onSidebarDrop }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);
		await dragOverAt(row, 20);

		await fireEvent.drop(row);

		expect(onSidebarDrop).not.toHaveBeenCalled();
	});

	it("dragleave clears the indicator without calling onSidebarDrop", async () => {
		const onSidebarDrop = vi.fn();
		const { container } = render(
			SidebarProjectListItem,
			baseProps({ sidebarDragId: "other-project", sidebarDragKind: "project", onSidebarDrop }),
		);
		const row = container.querySelector(".item") as HTMLElement;
		stubRect(row, 0, 40);
		await dragOverAt(row, 20);

		await fireEvent.dragLeave(row);

		expect(row).not.toHaveClass("drop-merge");
		expect(onSidebarDrop).not.toHaveBeenCalled();
	});
});

describe("SidebarProjectListItem — hover state after right-click menu closes (regression)", () => {
	// Some webviews (WebKitGTK on Linux) leave `:hover` stuck on the
	// right-clicked row after the popup closes, even though the pointer has
	// moved on — hover is tracked in JS instead so it can be forced off.
	it("closing a right-click-opened menu clears the row's hover state", async () => {
		const { container } = render(SidebarProjectListItem, baseProps());
		const row = screen.getByText("my-project").closest(".item") as HTMLElement;

		await fireEvent.mouseEnter(row);
		expect(row).toHaveClass("hovering");

		await fireEvent.contextMenu(row);
		await flush();
		expect(row).toHaveClass("hovering");

		await fireEvent.keyDown(window, { key: "Escape" });

		expect(row).not.toHaveClass("hovering");
		expect(container.querySelector('[role="menu"]')).toBeNull();
	});

	it("closing the overflow ('⋮') anchored menu leaves hover state untouched", async () => {
		render(SidebarProjectListItem, baseProps());
		const row = screen.getByText("my-project").closest(".item") as HTMLElement;

		await fireEvent.mouseEnter(row);
		await fireEvent.click(screen.getByRole("button", { name: "More actions for my-project" }));
		await flush();
		await fireEvent.keyDown(window, { key: "Escape" });

		expect(row).toHaveClass("hovering");
	});
});

// components.md v2.4: single-session rows get an inline close button beside
// the name, matching the affordance `Sidebar Session Sub-item` already has
// in grouped mode. Previously closing a lone session was reachable only by
// opening the ⋮ menu — two clicks and a hidden menu for the single most
// common action on an open project.
describe("SidebarProjectListItem — inline close button (single-session mode)", () => {
	it("renders a close button for a project with exactly one open session", () => {
		render(SidebarProjectListItem, baseProps({ sessions: [session("tab-1", 1)] }));

		expect(screen.getByRole("button", { name: "Close my-project terminal" })).toBeInTheDocument();
	});

	it("clicking it calls onCloseTerminal", async () => {
		const onCloseTerminal = vi.fn();
		render(SidebarProjectListItem, baseProps({ sessions: [session("tab-1", 1)], onCloseTerminal }));

		await fireEvent.click(screen.getByRole("button", { name: "Close my-project terminal" }));

		expect(onCloseTerminal).toHaveBeenCalledOnce();
	});

	it("clicking it does not also activate the row (which would re-focus the terminal being closed)", async () => {
		const onOpen = vi.fn();
		render(SidebarProjectListItem, baseProps({ sessions: [session("tab-1", 1)], onOpen }));

		await fireEvent.click(screen.getByRole("button", { name: "Close my-project terminal" }));

		expect(onOpen).not.toHaveBeenCalled();
	});

	it("is absent with no open session — there is nothing to close", () => {
		render(SidebarProjectListItem, baseProps({ sessions: [] }));

		expect(screen.queryByRole("button", { name: "Close my-project terminal" })).toBeNull();
	});

	it("is absent in grouped mode — closing there is per-session, on each sub-item", () => {
		render(SidebarProjectListItem, baseProps({ sessions: [session("tab-1", 1), session("tab-2", 2)] }));

		expect(screen.queryByRole("button", { name: "Close my-project terminal" })).toBeNull();
	});
});

describe("SidebarProjectListItem — search match highlight (v3.14)", () => {
	it("wraps the matching run of the name in <mark>, keeping the full name's text", () => {
		const { container } = render(SidebarProjectListItem, baseProps({ highlight: "PROJ" }));
		const marks = container.querySelectorAll(".name mark");
		expect(marks).toHaveLength(1);
		expect(marks[0]).toHaveTextContent("proj");
		expect(container.querySelector(".name")).toHaveTextContent("my-project");
	});

	it("renders no <mark> without a query or without a match", () => {
		const a = render(SidebarProjectListItem, baseProps());
		expect(a.container.querySelector(".name mark")).toBeNull();
		a.unmount();
		const b = render(SidebarProjectListItem, baseProps({ highlight: "zzz" }));
		expect(b.container.querySelector(".name mark")).toBeNull();
	});
});

describe("git status (v3.34)", () => {
	it("shows the branch, and marks uncommitted changes in text and for screen readers", async () => {
		const { rerender } = render(SidebarProjectListItem, { props: baseProps({ branch: "main" }) });
		expect(screen.getByTitle("main")).toHaveTextContent(/^main$/);

		await rerender(baseProps({ branch: "main", dirty: true }));
		expect(screen.getByTitle("main (uncommitted changes)")).toHaveTextContent(/^main\*$/);
		expect(screen.getByLabelText("my-project, /home/user/my-project, branch main, uncommitted changes")).toBeInTheDocument();
	});

	it("shows nothing for a project without a branch", () => {
		const { container } = render(SidebarProjectListItem, { props: baseProps({ dirty: true }) });
		expect(container.querySelector(".git")).toBeNull();
		expect(screen.getByLabelText("my-project, /home/user/my-project")).toBeInTheDocument();
	});
});

describe("program status (FR-28, components.md v3.37)", () => {
	const blocked = { id: "", state: "blocked", app: "claude-code", msg: "approve Bash: ls" };

	it("says in words that a program needs the user, in place of the branch", () => {
		render(SidebarProjectListItem, {
			props: baseProps({ sessions: [session("t1", 1)], branch: "main", statusOf: () => blocked }),
		});
		expect(screen.getByText("needs you")).toHaveAttribute("title", "claude-code: approve Bash: ls");
		expect(screen.queryByText("main")).toBeNull();
		expect(screen.getByRole("button", { name: /my-project.*needs you/ })).toBeInTheDocument();
	});

	it("keeps the branch beside a program that is working, and shows its progress", () => {
		render(SidebarProjectListItem, {
			props: baseProps({ sessions: [session("t1", 1)], branch: "main", statusOf: () => ({ id: "", state: "working", progress: 40 }) }),
		});
		expect(screen.getByText("main")).toBeInTheDocument();
		expect(screen.getByText("40%")).toBeInTheDocument();
	});

	it("shows it on the session it belongs to when there are several", () => {
		render(SidebarProjectListItem, {
			props: baseProps({
				sessions: [session("t1", 1), session("t2", 2)],
				statusOf: (tabs: TabState[]) => (tabs.length === 1 && tabs[0].id === "t2" ? { id: "", state: "done" } : undefined),
			}),
		});
		expect(screen.getAllByText("done")).toHaveLength(1);
		expect(screen.getByText("done").closest(".sub-item")).toHaveTextContent("Session 2");
	});
});
