<script lang="ts">
	import Button from "$lib/components/Button.svelte";
	import Modal from "$lib/components/Modal.svelte";
	import SidebarProjectListItem from "$lib/components/SidebarProjectListItem.svelte";
	import SidebarFolder from "$lib/components/SidebarFolder.svelte";
	import ProjectFormModal from "./ProjectFormModal.svelte";
	import { appStore } from "$lib/stores/app.svelte";
	import { programStatus } from "$lib/stores/program-status.svelte";
	import { settingsStore } from "$lib/stores/settings.svelte";
	import {
		SIDEBAR_WIDTH_DEFAULT,
		SIDEBAR_WIDTH_MAX,
		SIDEBAR_WIDTH_MIN,
	} from "$lib/stores/settings.svelte";
	import { closeGuard } from "$lib/stores/close-guard.svelte";
	import { sessionIdsOf, terminalStore, type TabState } from "$lib/stores/terminal.svelte";
	import { filterProjects } from "$lib/project-filter";
	import type { SidebarDropBand } from "$lib/sidebar-drop-zones";
	import {
		deleteProject,
		closeTerminal,
		runningCommands,
		errorMessage,
		mergeProjects,
		moveProject,
		reorderFolder,
		renameFolder,
		listSidebarEntries,
		type FolderDto,
		type ProjectDto,
		type MoveDestinationDto,
	} from "$lib/api";
	import { disposeTerminalHandle } from "$lib/terminal-registry";

	let {
		onOpenProject,
		onForceNewTab,
	}: {
		onOpenProject: (project: ProjectDto) => void;
		/** FR-08 v1.3: Menu's "Open in new tab" — always opens an additional
		 *  tab, bypassing onOpenProject's switch-to-existing-tab behavior. */
		onForceNewTab: (project: ProjectDto) => void;
	} = $props();

	let formOpen = $state(false);
	let editingProject = $state<ProjectDto | undefined>(undefined);
	/** FR-11 "Add project here" (design v3.7): the folder the Add Project form
	 *  was opened from. Mutually exclusive with `editingProject` — one modal,
	 *  either an edit or a fixed-destination add. */
	let addToFolder = $state<FolderDto | undefined>(undefined);
	let pendingDelete = $state<ProjectDto | undefined>(undefined);
	let deleteError = $state("");

	/** v2.8: Export/Import (and their success flash) moved to SettingsModal's
	 *  Data group — this banner is now exclusively for drag/rename/move
	 *  failures (still Sidebar's own concern). The sidebar has no persistent
	 *  footer chrome anymore (components.md, Sidebar layout), so this only
	 *  ever renders conditionally, at the bottom of the list, while an error
	 *  is actually live — but it still needs an owned lifetime (design.md
	 *  v2.4 rule): every write goes through `flashError` (and every clear
	 *  through `dismissError`) so exactly one place owns the timer, the same
	 *  discipline the pre-v2.8 footer banner established. */
	let dragError = $state("");
	const ERROR_DISMISS_MS = 8000;
	let errorTimer: ReturnType<typeof setTimeout> | undefined;

	function flashError(message: string) {
		dragError = message;
		clearTimeout(errorTimer);
		errorTimer = setTimeout(() => (dragError = ""), ERROR_DISMISS_MS);
	}

	function dismissError() {
		clearTimeout(errorTimer);
		dragError = "";
	}

	// FR-11: while searching, folders/grouping are set aside in favor of a
	// flat, name-filtered project list — the design spec doesn't define how
	// search should interact with folder nesting (out of FR-11's stated
	// scope), so this is a deliberate simplification, not an oversight: a
	// flat "search mode" is simple to reason about and doesn't require
	// inventing nested-match-highlighting UI this pass wasn't asked for.
	const searching = $derived(appStore.search.trim().length > 0);
	/** v3.5: project-scope "active" — at least one open terminal session,
	 *  regardless of whether that session's tab is the currently active one.
	 *  Deliberately not "the active tab's project": filtering to that would
	 *  leave a one-row sidebar. */
	const activeOnly = $derived(appStore.sidebarFilters.active);
	/** Both search and the active-only filter render a flat project list
	 *  rather than the tree, extending search's existing simplification. In
	 *  either filtered view the visible order is not the real tree order, so
	 *  sidebar reorder/merge/ungrouped drop targets are disabled while one is
	 *  active; drag-to-split still works (it does not depend on list order). */
	const filteredView = $derived(searching || appStore.anyFilterActive);
	const filteredProjects = $derived.by(() => {
		if (!filteredView) return [];
		return filterProjects(appStore.allProjects, {
			query: appStore.search,
			activeOnly,
			sessionCount: (id) => terminalStore.sessionsForProject(id).length,
			invalidOnly: appStore.sidebarFilters.invalid,
			isInvalid: (id) => appStore.invalidProjectIds.has(id),
			dirtyOnly: appStore.sidebarFilters.dirty,
			isDirty: (id) => appStore.dirtyProjectIds.has(id),
		});
	});
	const emptyMessage = $derived.by(() => {
		const f = appStore.sidebarFilters;
		if (f.dirty && appStore.dirtyChecking) return "Checking git status…";
		// The pre-v3.18 wording for "only the active filter (± search)" is kept
		// verbatim; any other combination uses the generic wording.
		if (f.active && !f.invalid && !f.dirty) return searching ? "No matching active projects." : "No active projects.";
		if (appStore.anyFilterActive) return searching ? "No projects match this search and these filters." : "No projects match these filters.";
		return "No matching projects.";
	});

	function openEditForm(project: ProjectDto) {
		editingProject = project;
		addToFolder = undefined;
		formOpen = true;
	}

	/** FR-11 (design v3.7): "Add project here" — the same Add Project form,
	 *  with the folder fixed as the destination. Creating the project is the
	 *  form's job; this only carries the folder across. */
	function openAddToFolder(folder: FolderDto) {
		editingProject = undefined;
		addToFolder = folder;
		formOpen = true;
	}

	const statusOf = (tabs: TabState[]) => programStatus.of(tabs.flatMap(sessionIdsOf));

	/** FR-27: asks first if a program is still running in that session. */
	function requestCloseSession(tabId: string) {
		const tab = terminalStore.tabs.find((t) => t.id === tabId);
		if (tab) closeGuard.closeTerminals(sessionIdsOf(tab), () => closeSession(tabId));
	}

	/** What deleting the project in question would stop. */
	let deleteStops = $state<string[]>([]);
	async function askDelete(project: ProjectDto) {
		deleteError = "";
		deleteStops = [];
		pendingDelete = project;
		const ids = sessionsFor(project).flatMap(sessionIdsOf);
		if (ids.length === 0) return;
		const programs = await runningCommands(ids).catch(() => []);
		if (pendingDelete === project) deleteStops = [...new Set(programs)];
	}

	/** Closes exactly one session: tears down its PTY(s) via the backend,
	 *  then removes it from the store. Shared by Menu's "Close terminal"
	 *  (single-session mode) and a Sidebar Session Sub-item's close button —
	 *  both just need the tab id. */
	async function closeSession(tabId: string) {
		const closedSessionIds = terminalStore.closeTab(tabId);
		for (const sessionId of closedSessionIds) {
			try {
				await closeTerminal(sessionId);
			} catch {
				// Session may already be gone; closing still proceeds either way.
			}
			disposeTerminalHandle(sessionId);
		}
	}

	function sessionsFor(project: ProjectDto): TabState[] {
		return terminalStore.sessionsForProject(project.id);
	}

	/** PRD FR-08 v1.4 edge case: a project with open sessions must have all
	 *  of them closed before it can be deleted. */
	async function confirmDelete() {
		if (!pendingDelete) return;
		try {
			for (const session of sessionsFor(pendingDelete)) {
				await closeSession(session.id);
			}
			await deleteProject(pendingDelete.id);
			appStore.removeProject(pendingDelete.id);
			pendingDelete = undefined;
		} catch (e) {
			deleteError = errorMessage(e);
		}
	}

	/** FR-11: resolves a drop on any sidebar row (a project or a folder
	 *  header) into the right backend call, then refreshes the whole tree
	 *  from the backend rather than replaying the same tree surgery
	 *  client-side — simpler and impossible to drift from the source of
	 *  truth (`project_store`'s own move/merge/reorder logic), at this app's
	 *  personal-scale data size a full refetch per drag is effectively free.
	 *  `targetId` is only used for the merge case — the backend's own
	 *  `merge_or_join` resolves whether it's a project or a folder id. */
	async function handleSidebarDrop(
		band: SidebarDropBand,
		targetId: string,
		destination: MoveDestinationDto,
		indexInList: number,
	) {
		const dragged = appStore.sidebarDrag;
		appStore.stopDraggingSidebarEntry();
		if (!dragged || dragged.id === targetId) return;

		try {
			if (band === "merge") {
				if (dragged.kind === "folder") return; // folders never merge — the UI already prevents offering this
				await mergeProjects(dragged.id, targetId);
			} else {
				const index = band === "before" ? indexInList : indexInList + 1;
				if (dragged.kind === "folder") {
					await reorderFolder(dragged.id, index);
				} else {
					await moveProject(dragged.id, destination, index);
				}
			}
			appStore.setEntries(await listSidebarEntries());
		} catch (e) {
			flashError(errorMessage(e));
		}
	}

	async function handleRenameFolder(folderId: string, name: string) {
		try {
			await renameFolder(folderId, name);
			appStore.setEntries(await listSidebarEntries());
		} catch (e) {
			flashError(errorMessage(e));
		}
	}

	/** FR-11: persists a folder's expand/collapse toggle. `settingsStore`
	 *  already rolls its own state back on a failed save (which flows back
	 *  into `SidebarFolder`'s display via its `expanded` prop) — this only
	 *  needs to surface the error, same as every other mutating action here. */
	async function handleToggleFolderExpanded(folderId: string, expanded: boolean) {
		try {
			await settingsStore.setFolderExpanded(folderId, expanded);
		} catch (e) {
			flashError(errorMessage(e));
		}
	}

	// ── FR-18 (design v3.7): user-resizable width ────────────────────────
	let sidebarEl = $state<HTMLElement>();
	let resizing = $state(false);
	/** Window width, tracked so the effective max can be capped at 50% of the
	 *  app width (components.md, Sidebar layout). A plain viewport listener,
	 *  not Tauri's `onResized`: this is a CSS-layout question, and the
	 *  webview already reports the answer. */
	let viewportWidth = $state(typeof window === "undefined" ? 0 : window.innerWidth);

	$effect(() => {
		const onWindowResize = () => (viewportWidth = window.innerWidth);
		window.addEventListener("resize", onWindowResize);
		return () => window.removeEventListener("resize", onWindowResize);
	});

	/** The token bound is the normal case; the 50%-of-window cap keeps a
	 *  maximum-width sidebar from taking most of a small window.
	 *  `--sidebar-width-min` stays a hard floor with no window exception: on
	 *  a window too narrow for both sides' minimums the sidebar keeps 180px
	 *  and the terminal area takes the squeeze (Ctrl+B is one keystroke away). */
	const maxSidebarWidth = $derived(
		Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, Math.floor(viewportWidth / 2))),
	);
	const sidebarWidth = $derived(Math.min(settingsStore.sidebarWidth, maxSidebarWidth));

	/** Persists the width through the store's *token* clamp only — deliberately
	 *  not `maxSidebarWidth`. The 50%-of-window cap is a display constraint
	 *  (components.md, Sidebar layout; PRD FR-18 edge cases): the stored value
	 *  is the user's intent, so a narrow window must never rewrite a 480px
	 *  preference down to the temporary 300px it can show. Drags persist their
	 *  already-capped preview separately, because a drag *is* an explicit
	 *  choice of the width the user can see. */
	function persistSidebarWidth(px: number) {
		settingsStore.setSidebarWidth(px).catch((e) => flashError(errorMessage(e)));
	}

	function startResizeDrag(e: PointerEvent) {
		if (!sidebarEl || e.button !== 0) return;
		// The whole drag is a pointer gesture, not a text selection or a native
		// drag; canceling the default also keeps the webview from starting one.
		// It would otherwise also suppress the mousedown default that gives the
		// handle focus, so focus is restored by hand right below — arrow keys
		// must work after a click, without a Tab in between.
		e.preventDefault();
		const handleEl = e.currentTarget as HTMLElement;
		handleEl.focus();
		const startRect = sidebarEl.getBoundingClientRect();
		const dockedRight = settingsStore.sidebarPosition === "right";
		/** The width to put back if the gesture is cancelled mid-drag. */
		const startWidth = settingsStore.sidebarWidth;
		resizing = true;
		let moved = false;
		// Held for the whole drag: over the terminal area the pointer would
		// otherwise show a text/pointer cursor, and text selection would smear
		// the drag across the UI.
		const previousUserSelect = document.body.style.userSelect;
		const previousCursor = document.body.style.cursor;
		document.body.style.userSelect = "none";
		document.body.style.cursor = "col-resize";
		// Feature-guarded because jsdom has no pointer capture at all. It keeps
		// the drag alive once the pointer leaves the handle's 6px hit area and
		// crosses the terminal area — without it a fast drag stops tracking.
		handleEl.setPointerCapture?.(e.pointerId);

		function endDrag() {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", cancelDrag);
			window.removeEventListener("blur", cancelDrag);
			// Releasing a pointer id this element never captured throws in real
			// browsers, so check first — jsdom has neither method.
			if (handleEl.hasPointerCapture?.(e.pointerId)) handleEl.releasePointerCapture?.(e.pointerId);
			document.body.style.userSelect = previousUserSelect;
			document.body.style.cursor = previousCursor;
			resizing = false;
		}
		function onMove(ev: PointerEvent) {
			moved = true;
			const raw = dockedRight ? startRect.right - ev.clientX : ev.clientX - startRect.left;
			// Preview only — a drag emits dozens of these per second, and none
			// of them is a decision worth writing to settings.json.
			settingsStore.previewSidebarWidth(raw, maxSidebarWidth);
		}
		function onUp() {
			// Read before `endDrag` clears the drag state, and after the last
			// preview so the width the user actually saw is what sticks.
			const width = settingsStore.sidebarWidth;
			endDrag();
			// A click that never moved is not a resize — nothing to persist
			// (this is also what keeps a double-click's two down/up pairs from
			// saving before the reset's own save).
			if (!moved) return;
			// A drag that ends *at* the display cap couldn't express anything
			// wider, so it is not evidence that the user wants a narrower
			// sidebar than they already had — keep the stored width in that
			// case. Rectifying a real jump (480 → 300) is fine, silently
			// rewriting a 480px preference because a small window has a 300px
			// ceiling is the same bug the keyboard path above avoids.
			const atCap = width >= maxSidebarWidth;
			persistSidebarWidth(atCap && startWidth > width ? startWidth : width);
		}
		/** The webview can cancel the gesture (OS gesture takeover, the pointer
		 *  lost to another window) without ever sending pointerup; a window
		 *  `blur` means the same thing for our purposes. Neither is a resize,
		 *  so nothing is persisted — and the live preview is rolled back to the
		 *  width the drag started from, so the sidebar never keeps a width that
		 *  settings.json doesn't have. The drag's global side effects (body
		 *  cursor/selection, `resizing`) are cleaned up either way. */
		function cancelDrag() {
			settingsStore.previewSidebarWidth(startWidth);
			endDrag();
		}
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", cancelDrag);
		window.addEventListener("blur", cancelDrag);
	}

	function handleResizeKeydown(e: KeyboardEvent) {
		// The keys move the *divider* in its own geometric direction, so a
		// right-docked sidebar grows when the arrow points left — no remapping.
		// Home/End are the bounds themselves (min/max width), independent of
		// which side the sidebar is docked on.
		const screenDelta = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
		let next: number | null = null;
		if (screenDelta !== 0) {
			const widthDelta = settingsStore.sidebarPosition === "right" ? -screenDelta : screenDelta;
			// Steps start from the *stored* width, not the rendered one: on a
			// narrow window the rendered value is the temporary 50% cap, and
			// stepping from it would persist that cap over the user's choice.
			next = settingsStore.sidebarWidth + widthDelta * (e.shiftKey ? 64 : 16);
		} else if (e.key === "Home") {
			next = SIDEBAR_WIDTH_MIN;
		} else if (e.key === "End") {
			// The visible max — except when the stored width is already wider
			// than a narrow window can show, in which case End must not shrink
			// that stored preference down to the cap (same rule as `persistSidebarWidth`).
			next = Math.max(maxSidebarWidth, settingsStore.sidebarWidth);
		}
		if (next === null) return;
		e.preventDefault();
		persistSidebarWidth(next);
	}

	function resetSidebarWidth() {
		persistSidebarWidth(SIDEBAR_WIDTH_DEFAULT);
	}

	/** FR-11: dropping on genuinely empty list space (below the last row) —
	 *  the "ungrouped" drop target — moves a dragged project back to the very
	 *  end of the top level. Row-level drops call `stopPropagation()` so this
	 *  only ever fires for a drop that no row itself claimed. */
	function handleListDragOver(e: DragEvent) {
		if (!appStore.sidebarDrag || filteredView) return;
		e.preventDefault();
	}

	async function handleListDrop(e: DragEvent) {
		e.preventDefault();
		// Filtered views have no meaningful tree position to drop into — see
		// `filteredView` above.
		if (filteredView) return;
		const dragged = appStore.sidebarDrag;
		appStore.stopDraggingSidebarEntry();
		if (!dragged || dragged.kind !== "project") return;
		try {
			await moveProject(dragged.id, { type: "topLevel" }, appStore.entries.length);
			appStore.setEntries(await listSidebarEntries());
		} catch (e) {
			flashError(errorMessage(e));
		}
	}
</script>

{#snippet memberRow(project: ProjectDto, index: number, destination: MoveDestinationDto)}
	{@const sessions = sessionsFor(project)}
	<SidebarProjectListItem
		{project}
		{sessions}
		activeTabId={terminalStore.activeTabId}
		invalid={appStore.invalidProjectIds.has(project.id)}
		highlight={appStore.search}
		branch={appStore.projectBranches[project.id]}
		dirty={appStore.dirtyProjectIds.has(project.id)}
		{statusOf}
		onOpen={() => onOpenProject(project)}
		onForceNewTab={() => onForceNewTab(project)}
		onSwitchSession={(tabId) => terminalStore.setActiveTab(tabId)}
		onCloseTerminal={() => sessions[0] && requestCloseSession(sessions[0].id)}
		onCloseSession={requestCloseSession}
		onEdit={() => openEditForm(project)}
		onDelete={() => askDelete(project)}
		onDragStart={() => {
			if (sessions.length === 0) terminalStore.startDraggingSpawn(project.id, project.name, project.path);
			else terminalStore.startDraggingTab(sessions[0].id);
			appStore.startDraggingSidebarEntry("project", project.id);
		}}
		onSessionDragStart={(tabId) => terminalStore.startDraggingTab(tabId)}
		onDragEnd={() => {
			terminalStore.stopDragging();
			appStore.stopDraggingSidebarEntry();
		}}
		nested={destination.type === "folder"}
		sidebarDragId={filteredView ? null : (appStore.sidebarDrag?.id ?? null)}
		sidebarDragKind={filteredView ? null : (appStore.sidebarDrag?.kind ?? null)}
		onSidebarDrop={filteredView
			? undefined
			: (band) => handleSidebarDrop(band, project.id, destination, index)}
	/>
{/snippet}

<aside class="sidebar" bind:this={sidebarEl} style={`--sidebar-width: ${sidebarWidth}px`}>
	<!-- svelte-ignore a11y_no_static_element_interactions -- FR-11 "ungrouped" drop target: a project dragged onto genuinely empty list space (below the last row) moves back to top level. Drag has no keyboard equivalent anywhere in this app (documented gap, components.md Sidebar Folder Accessibility) — this container is a drop *target* only, never itself clicked/focused. -->
	<div class="list" ondragover={handleListDragOver} ondrop={handleListDrop}>
		{#if filteredView}
			{#each filteredProjects as project, i (project.id)}
				{@render memberRow(project, i, { type: "topLevel" })}
			{/each}
			{#if filteredProjects.length === 0}
				<p class="empty">{emptyMessage}</p>
			{/if}
		{:else}
			{#each appStore.entries as entry, topIndex (entry.id)}
				{#if entry.type === "project"}
					{@render memberRow(entry, topIndex, { type: "topLevel" })}
				{:else}
					<SidebarFolder
						folder={entry}
						expanded={settingsStore.isFolderExpanded(entry.id)}
						onToggleExpanded={(expanded) => handleToggleFolderExpanded(entry.id, expanded)}
						sidebarDragId={appStore.sidebarDrag?.id ?? null}
						sidebarDragKind={appStore.sidebarDrag?.kind ?? null}
						onSidebarDrop={(band) => handleSidebarDrop(band, entry.id, { type: "topLevel" }, topIndex)}
						onDragStart={() => appStore.startDraggingSidebarEntry("folder", entry.id)}
						onDragEnd={() => appStore.stopDraggingSidebarEntry()}
						onRename={(name) => handleRenameFolder(entry.id, name)}
						onAddProject={() => openAddToFolder(entry)}
						status={statusOf(entry.members.flatMap(sessionsFor))}
						{memberRow}
					/>
				{/if}
			{/each}
			{#if appStore.entries.length === 0}
				<p class="empty">No projects yet. Click <strong>+ Add project</strong> to get started.</p>
			{/if}
		{/if}
	</div>
	{#if dragError}
		<div class="error-banner" role="alert">
			<p class="error">{dragError}</p>
			<button class="error-dismiss" aria-label="Dismiss error" onclick={dismissError}>✕</button>
		</div>
	{/if}
</aside>

<!-- FR-18 (v3.7) — the sidebar's terminal-facing edge. It reuses
     PaneNodeView's exact divider mechanic (a 1px line plus a 6px-per-side
     invisible `::after` hit area) rather than inventing a second resize
     vocabulary. Rendered as a flex *sibling after* the aside, so the app
     shell's existing `row-reverse` puts it on the terminal side for a
     right-docked sidebar too — never mirrored by hand. Not rendered while
     the sidebar is hidden, because this whole component isn't. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -- WAI-ARIA "window splitter" pattern: a focusable, keyboard-resizable separator (the same role PaneNodeView's dividers carry) -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- same: pointer/keyboard handlers are required for this pattern -->
<div
	class="resize-handle"
	class:dragging={resizing}
	role="separator"
	aria-orientation="vertical"
	aria-label="Resize sidebar"
	aria-valuenow={sidebarWidth}
	aria-valuemin={SIDEBAR_WIDTH_MIN}
	aria-valuemax={maxSidebarWidth}
	tabindex="0"
	onpointerdown={startResizeDrag}
	onkeydown={handleResizeKeydown}
	ondblclick={resetSidebarWidth}
></div>

<ProjectFormModal
	open={formOpen}
	project={editingProject}
	destinationFolder={addToFolder}
	onClose={() => {
		formOpen = false;
		// Cleared only on close, not on open: the modal reads it during save.
		addToFolder = undefined;
	}}
/>

<Modal
	open={!!pendingDelete}
	title="Delete project"
	variant="confirm"
	onClose={() => (pendingDelete = undefined)}
>
	{#snippet children()}
		<p>
			Delete <strong>{pendingDelete?.name}</strong>? This removes it from Terminal Navigator only —
			the project folder on disk is not affected.
		</p>
		{#if deleteStops.length > 0}
			<p>Its terminals will be closed. Still running there: <strong>{deleteStops.join(", ")}</strong>.</p>
		{/if}
		{#if deleteError}<p class="error">{deleteError}</p>{/if}
	{/snippet}
	{#snippet footer()}
		<Button variant="secondary" onclick={() => (pendingDelete = undefined)}>Cancel</Button>
		<Button variant="danger" onclick={confirmDelete}>Delete project</Button>
	{/snippet}
</Modal>

<style>
	.sidebar {
		width: var(--sidebar-width);
		height: 100%;
		display: flex;
		flex-direction: column;
		/* FR-15: paints at the scrim alpha so the sidebar is see-through too
		   (whole-app scope). Stacks over body's scrim, so it is always MORE
		   opaque than the root — never give it a lower alpha (design.md §4.7). */
		background: var(--color-surface-scrim);
		/* v3.7: no border here anymore — the 1px divider between sidebar and
		   terminal area is the resize handle's own background (one line, not
		   two), which also follows sidebarPosition via flex order. */
	}

	/* FR-18 (v3.7) — reuses PaneNodeView's `.divider-row` mechanic verbatim:
	   1px line, 6px-per-side invisible hit area via `::after`. Hover/drag
	   recolor the same 1px line instead of thickening it — a thickness change
	   would shift the terminal area every time the pointer crossed the edge.
	   No width transition, ever: the panel must follow the pointer directly. */
	.resize-handle {
		flex-shrink: 0;
		width: var(--pane-divider-width);
		background: var(--color-border);
		cursor: col-resize;
		position: relative;
	}

	.resize-handle::after {
		content: "";
		position: absolute;
		inset: 0 calc(var(--pane-divider-hit-area) * -1);
	}

	.resize-handle:hover,
	.resize-handle.dragging {
		background: var(--color-primary);
	}

	.resize-handle:focus-visible {
		outline: 2px solid var(--color-focus);
		outline-offset: 2px;
	}

	.list {
		flex: 1;
		overflow-y: auto;
		padding: 0 var(--space-2);
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.empty {
		padding: var(--space-4) var(--space-3);
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.error {
		margin: 0;
		color: var(--color-danger);
		font-size: var(--text-xs);
	}

	/* v2.8: no longer inside a persistent footer (Sidebar has none anymore) —
	   this only mounts while `dragError` is actually set, so it needs its own
	   spacing rather than inheriting a footer's padding/border-top. */
	.error-banner {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-3);
		border-top: var(--border-width-sm) solid var(--color-border);
	}

	.error-banner > .error {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.error-dismiss {
		flex-shrink: 0;
		background: transparent;
		border: none;
		color: var(--color-danger);
		cursor: pointer;
		padding: 0 var(--space-1);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
		line-height: var(--leading-xs);
	}

	.error-dismiss:hover {
		background: var(--color-surface-elevated);
	}

	.error-dismiss:focus-visible {
		outline: 2px solid var(--color-focus);
		outline-offset: -2px;
	}
</style>
