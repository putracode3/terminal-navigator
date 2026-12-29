// App-wide reactive state: load status + the sidebar tree (projects and,
// since FR-11, folders). Svelte 5 runes store — a single shared instance
// (module singleton). ADR-0014 removed the lock/unlock state machine —
// `ready`/`needsMigration` below replace it with a one-time startup
// sequence instead of a persistent security gate.
import type { ProjectDto, SidebarEntryDto } from "$lib/api";

/** FR-11: the sidebar-internal drag currently in progress (folder
 * create/join/reorder), or null. Deliberately separate from
 * `terminalStore.dragSource` (drag-to-split, targeting terminal panes) — the
 * same physical drag can set both at once, disambiguated entirely by what
 * kind of element it ends up dropped on (a pane vs. another sidebar row). */
export type SidebarDragKind = "project" | "folder";
export interface SidebarDragSource {
	kind: SidebarDragKind;
	id: string;
}

/** Every project in the tree, top-level and folder-nested alike, in display
 * order — for consumers that genuinely need "every project regardless of
 * grouping" (duplicate-path checks, path-validity checks), not the tree
 * shape itself. */
function flattenProjects(entries: SidebarEntryDto[]): ProjectDto[] {
	const result: ProjectDto[] = [];
	for (const entry of entries) {
		if (entry.type === "project") {
			result.push(entry);
		} else {
			result.push(...entry.members);
		}
	}
	return result;
}

/** Replaces a project wherever it currently lives (top-level or inside a
 * folder) — mirrors `find_project_mut`'s reach in the Rust store. */
function replaceProject(entries: SidebarEntryDto[], updated: ProjectDto): SidebarEntryDto[] {
	return entries.map((entry) => {
		if (entry.type === "project") {
			return entry.id === updated.id ? { ...updated, type: "project" as const } : entry;
		}
		return { ...entry, members: entry.members.map((m) => (m.id === updated.id ? updated : m)) };
	});
}

/** Removes a project wherever it lives, pruning a folder that becomes empty
 * as a result — mirrors `remove_project_by_id`'s invariant client-side too,
 * so the UI doesn't show a stale empty folder until the next full reload. */
function removeProjectEntry(entries: SidebarEntryDto[], id: string): SidebarEntryDto[] {
	return entries
		.filter((entry) => !(entry.type === "project" && entry.id === id))
		.map((entry) =>
			entry.type === "folder" ? { ...entry, members: entry.members.filter((m) => m.id !== id) } : entry,
		)
		.filter((entry) => !(entry.type === "folder" && entry.members.length === 0));
}

/** A project not yet present anywhere in the tree is a brand-new one (via
 * `add_project`) — it always starts ungrouped at top level, mirroring the
 * Rust store's own `add()`, which only ever pushes a fresh top-level entry. */
function upsertProjectEntries(entries: SidebarEntryDto[], project: ProjectDto): SidebarEntryDto[] {
	const exists = flattenProjects(entries).some((p) => p.id === project.id);
	if (!exists) return [...entries, { ...project, type: "project" as const }];
	return replaceProject(entries, project);
}

export type SidebarFilterKey = "active" | "invalid" | "dirty";

class AppStore {
	/** True once `initStore`/`migrateAndLoad` has resolved and `entries`
	 *  reflects real data — replaces the old `locked` flag (ADR-0014). */
	ready = $state(false);
	/** True when `initStore` reported the data file is still in the
	 *  pre-ADR-0014 encrypted format — the app should show a one-time
	 *  migration prompt instead of the normal shell until this resolves. */
	needsMigration = $state(false);
	entries = $state<SidebarEntryDto[]>([]);
	/** Manual full hide/show (v1.4 "Sidebar show/hide toggle"). v3.7 removed
	 *  the automatic breakpoint icon-rail collapse the FR-18 resize handle
	 *  replaced, so this is now the sidebar's only visibility switch — and
	 *  while hidden neither the sidebar nor its resize handle is rendered. */
	sidebarHidden = $state(false);
	/** v3.5 / v3.18: sidebar content filters, combinable (AND). `active` keeps
	 *  projects with at least one open terminal session (project scope, not
	 *  "currently active tab"); `invalid` keeps projects whose folder no longer
	 *  exists; `dirty` keeps projects whose git work tree has uncommitted
	 *  changes. Session-only, deliberately not persisted, mirroring
	 *  `sidebarHidden` rather than a Settings preference. */
	sidebarFilters = $state<Record<SidebarFilterKey, boolean>>({ active: false, invalid: false, dirty: false });
	/** v3.18: project ids whose path is missing on disk. Written by the
	 *  Sidebar's path check (it already ran it for the invalid-row styling),
	 *  read by the filter and the Title Bar's result count. */
	invalidProjectIds = $state<Set<string>>(new Set());
	/** v3.34: git branch by project id; projects without one are absent. */
	projectBranches = $state<Record<string, string>>({});
	/** v3.18: project ids with uncommitted git changes. Finding out costs a
	 *  `git` process per repo, so it covers every project only while the
	 *  `dirty` filter is on, and otherwise those with an open terminal. */
	dirtyProjectIds = $state<Set<string>>(new Set());
	/** True while a dirty-status pass is in flight. */
	dirtyChecking = $state(false);
	/** Bumped to ask the Sidebar to re-run the dirty pass (git status goes
	 *  stale the moment the user commits in a terminal). */
	dirtyRefreshRequest = $state(0);
	sidebarDrag = $state<SidebarDragSource | null>(null);
	/** v2.8: the project search query. Lives here (not local to a single
	 *  component) because the Title Bar owns the search `Input` while
	 *  `Sidebar` owns the filtered list it drives — the same
	 *  shared-cross-pane-state role `sidebarHidden` already plays. */
	search = $state("");
	/** v3.6: bumped by the rebindable `sidebar.search` shortcut (Ctrl+F) to
	 *  ask the Title Bar's search field to take focus. A counter, not a
	 *  boolean — the Title Bar's focus effect must re-run on every press,
	 *  including repeat presses while the field already has focus. */
	searchFocusRequest = $state(0);

	/** Every project regardless of folder membership — see `flattenProjects`. */
	get allProjects(): ProjectDto[] {
		return flattenProjects(this.entries);
	}

	/** The FR-01 seeded "Home" entry, found by name like any other project
	 *  lookup — it isn't protected or specially tracked (FR-01 edge cases:
	 *  editable, deletable, renamable like any entry). `null` once the user
	 *  has deleted or renamed it, which is a normal, non-error state for
	 *  callers (e.g. launch auto-open) to just no-op on. */
	get homeProject(): ProjectDto | null {
		return this.allProjects.find((p) => p.name === "Home") ?? null;
	}

	toggleSidebar() {
		this.sidebarHidden = !this.sidebarHidden;
	}

	get anyFilterActive(): boolean {
		const f = this.sidebarFilters;
		return f.active || f.invalid || f.dirty;
	}

	/** v3.22: the filters that live in the funnel menu (everything except the
	 *  dedicated Active-terminals button). Drives the funnel's filled/dot state. */
	get menuFilterActive(): boolean {
		return this.sidebarFilters.invalid || this.sidebarFilters.dirty;
	}

	toggleFilter(key: SidebarFilterKey) {
		this.sidebarFilters[key] = !this.sidebarFilters[key];
	}

	clearFilters() {
		this.sidebarFilters.active = false;
		this.sidebarFilters.invalid = false;
		this.sidebarFilters.dirty = false;
	}

	/** v3.22: the funnel menu's "Clear filters" — resets only the filters the
	 *  menu owns, leaving the dedicated Active-terminals toggle as it is. */
	clearMenuFilters() {
		this.sidebarFilters.invalid = false;
		this.sidebarFilters.dirty = false;
	}

	refreshDirty() {
		this.dirtyRefreshRequest += 1;
	}

	/** v3.6: see `searchFocusRequest` — the Title Bar owns the actual
	 *  `focus()` call, since only it has the input element. */
	focusSearch() {
		this.searchFocusRequest += 1;
	}

	/** v3.25: the rebindable `sidebar.clearSearch` shortcut (Ctrl+Shift+F) —
	 *  empties the query only. Filters and keyboard focus stay as they are, so
	 *  it can be pressed from inside a terminal without interrupting typing. */
	clearSearch() {
		this.search = "";
	}

	/** ADR-0014: called after either `initStore` or `migrateAndLoad`
	 *  resolves — same end state either way, so one method covers both. */
	finishLoading(entries: SidebarEntryDto[]) {
		this.entries = entries;
		this.ready = true;
		this.needsMigration = false;
	}

	setNeedsMigration() {
		this.needsMigration = true;
	}

	setEntries(entries: SidebarEntryDto[]) {
		this.entries = entries;
	}

	upsertProject(project: ProjectDto) {
		this.entries = upsertProjectEntries(this.entries, project);
	}

	removeProject(id: string) {
		this.entries = removeProjectEntry(this.entries, id);
	}

	/** FR-11: the same physical sidebar-row drag that may also be feeding
	 *  `terminalStore.dragSource` for drag-to-split — see this field's own
	 *  doc comment for why the two stay separate. */
	startDraggingSidebarEntry(kind: SidebarDragKind, id: string) {
		this.sidebarDrag = { kind, id };
	}

	stopDraggingSidebarEntry() {
		this.sidebarDrag = null;
	}
}

export const appStore = new AppStore();
