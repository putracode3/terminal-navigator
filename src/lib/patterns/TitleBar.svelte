<script lang="ts">
	// components.md — Title Bar pattern (v2.8, ADR-0013). Replaces the native
	// OS title bar entirely (decorations: false) — full window width, three
	// zones: left (Settings, + Add project — relocated from the old sidebar
	// footer), right-of-middle tools cluster (search + sidebar-toggle +
	// filter — v3.8 moved it from the bar's center to sit beside the window
	// controls), far right (window controls, always right-anchored regardless
	// of settingsStore.sidebarPosition).
	import { getCurrentWindow } from "@tauri-apps/api/window";
	import { focusActiveTerminal } from "$lib/focus-active-terminal";
	import Button from "$lib/components/Button.svelte";
	import Menu, { type MenuItemDef } from "$lib/components/Menu.svelte";
	import ProjectFormModal from "./ProjectFormModal.svelte";
	import SettingsModal, { type SettingsCategory } from "./SettingsModal.svelte";
	import { appStore } from "$lib/stores/app.svelte";
	import { tooltip } from "$lib/tooltip";
	import { settingsStore } from "$lib/stores/settings.svelte";
	import { remoteStore } from "$lib/stores/remote.svelte";
	import { terminalStore } from "$lib/stores/terminal.svelte";
	import { filterProjects, splitMatches } from "$lib/project-filter";
	import type { ProjectDto } from "$lib/api";

	// v3.19: choosing a result from the search dropdown opens the project the
	// same way a sidebar row click does (the page owns that logic).
	let { onOpenProject }: { onOpenProject?: (project: ProjectDto) => void } = $props();

	let addFormOpen = $state(false);
	let settingsOpen = $state(false);
	let settingsCategory = $state<SettingsCategory>("appearance");

	const tauriWindow = getCurrentWindow();
	let maximized = $state(false);
	let searchInput = $state<HTMLInputElement | null>(null);

	// v3.7 (components.md, Title Bar → Search field & clear control): the ✕
	// exists only while something is actually clearable, and its accessible
	// name says what it will clear — the filter half is otherwise invisible to
	// a screen-reader user, since the funnel's own label lives on another button.
	// The query test is on the *trimmed* value, matching what actually filters
	// the list (Sidebar.svelte's own `search.trim()`): a whitespace-only query
	// narrows nothing, so offering to clear it would be a control with no effect.
	const clearable = $derived(appStore.search.trim().length > 0 || appStore.anyFilterActive);
	const clearLabel = $derived(
		appStore.search.trim().length > 0 && appStore.anyFilterActive
			? "Clear search and filters"
			: appStore.search.trim().length > 0
				? "Clear search"
				: "Clear filters",
	);

	// v3.13 / v3.18: result count, shown whenever the list is narrowed — by a
	// typed query *or* by any filter. Computed with the very same predicate
	// the sidebar list uses (project-filter.ts), against the full project
	// count, so "3/24" is exactly "3 rows shown of 24". While a git pass is
	// still running the dirty half is unknown, so the numerator shows "…".
	const searching = $derived(appStore.search.trim().length > 0);
	const narrowed = $derived(searching || appStore.anyFilterActive);
	const countPending = $derived(appStore.sidebarFilters.dirty && appStore.dirtyChecking);
	const matchCount = $derived(
		filterProjects(appStore.allProjects, {
			query: appStore.search,
			activeOnly: appStore.sidebarFilters.active,
			sessionCount: (id) => terminalStore.sessionsForProject(id).length,
			invalidOnly: appStore.sidebarFilters.invalid,
			isInvalid: (id) => appStore.invalidProjectIds.has(id),
			dirtyOnly: appStore.sidebarFilters.dirty,
			isDirty: (id) => appStore.dirtyProjectIds.has(id),
		}).length,
	);
	const totalCount = $derived(appStore.allProjects.length);

	// v3.19: search-results dropdown (WAI-ARIA combobox + listbox). Lists the
	// same projects the sidebar's flat filtered view shows (so it can never
	// disagree with the list), capped at MAX_SUGGESTIONS. Opens only while the
	// field is focused and the trimmed query is non-empty.
	const MAX_SUGGESTIONS = 8;
	const suggestions = $derived(
		searching
			? filterProjects(appStore.allProjects, {
					query: appStore.search,
					activeOnly: appStore.sidebarFilters.active,
					sessionCount: (id) => terminalStore.sessionsForProject(id).length,
					invalidOnly: appStore.sidebarFilters.invalid,
					isInvalid: (id) => appStore.invalidProjectIds.has(id),
					dirtyOnly: appStore.sidebarFilters.dirty,
					isDirty: (id) => appStore.dirtyProjectIds.has(id),
				})
			: [],
	);
	const shown = $derived(suggestions.slice(0, MAX_SUGGESTIONS));
	let searchFocused = $state(false);
	let dismissedFor = $state<string | null>(null); // query text the user Esc-closed the list for
	let activeIndex = $state(-1);
	const dropdownOpen = $derived(searchFocused && searching && dismissedFor !== appStore.search);
	const activeOptionId = $derived(dropdownOpen && activeIndex >= 0 && activeIndex < shown.length ? `search-opt-${activeIndex}` : undefined);

	// A changed query always re-opens the list and resets the highlight. The
	// dismissal is forgotten as soon as the text differs, so retyping the very
	// query that was dismissed earlier opens it again.
	$effect(() => {
		const q = appStore.search;
		activeIndex = -1;
		if (dismissedFor !== null && q !== dismissedFor) dismissedFor = null;
	});

	function chooseSuggestion(project: ProjectDto) {
		onOpenProject?.(project);
		dismissedFor = appStore.search;
		// v3.21: the search is done once a project is chosen — keyboard focus
		// goes to the terminal pane the user just selected.
		focusActiveTerminal();
	}

	// v3.18: the funnel opens a menu of combinable filters (checkable items that
	// keep the menu open, so several can be toggled in one visit).
	let filterMenuOpen = $state(false);
	const filterItems = $derived<MenuItemDef[]>([
		{
			label: "Invalid path",
			checked: appStore.sidebarFilters.invalid,
			keepOpen: true,
			onSelect: () => appStore.toggleFilter("invalid"),
		},
		{
			label: "Git changes",
			checked: appStore.sidebarFilters.dirty,
			keepOpen: true,
			onSelect: () => appStore.toggleFilter("dirty"),
		},
		...(appStore.menuFilterActive
			? [{ label: "Clear filters", keepOpen: true, onSelect: () => appStore.clearMenuFilters() } satisfies MenuItemDef]
			: []),
	]);
	const filterCount = $derived(Number(appStore.sidebarFilters.invalid) + Number(appStore.sidebarFilters.dirty));

	function openFilterMenu() {
		// Git status goes stale as soon as the user commits in a terminal, so
		// opening the menu re-runs the pass (a no-op while that filter is off).
		appStore.refreshDirty();
		filterMenuOpen = !filterMenuOpen;
	}

	// v3.10: tooltips carry the *current* binding (rebindable in Settings), read
	// live from the store rather than hard-coded, and are omitted if unbound.
	const withShortcut = (label: string, actionId: string) => {
		const combo = settingsStore.keybindings[actionId];
		return combo ? `${label} (${combo})` : label;
	};

	/** v3.7: clears both things that can narrow the list — the query and the
	 *  active-only filter — because "show me everything again" is the single
	 *  question the user is asking (v3.18: every filter, not just one). Focus returns to the field so typing
	 *  immediately replaces the old query (the Ctrl+F convention, continued). */
	function clearSearchAndFilter() {
		appStore.search = "";
		appStore.clearFilters();
		searchInput?.focus();
	}

	function handleSearchKeydown(e: KeyboardEvent) {
		if (dropdownOpen && shown.length > 0) {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				activeIndex = (activeIndex + 1) % shown.length;
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				activeIndex = activeIndex <= 0 ? shown.length - 1 : activeIndex - 1;
				return;
			}
			if (e.key === "Enter") {
				// Enter with nothing highlighted opens the top result: the fast path.
				e.preventDefault();
				chooseSuggestion(shown[activeIndex >= 0 ? activeIndex : 0]);
				return;
			}
		}
		// Escape closes an open list first; only a second Escape clears.
		if (e.key === "Escape" && dropdownOpen) {
			e.preventDefault();
			dismissedFor = appStore.search;
			return;
		}
		// Escape is the clear control's keyboard path. With nothing clearable
		// it is deliberately not intercepted — it must not steal the key from
		// the rest of the app.
		if (e.key === "Escape" && clearable) {
			e.preventDefault();
			clearSearchAndFilter();
		}
	}

	// v3.6: the rebindable `sidebar.search` shortcut (Ctrl+F) bumps
	// `appStore.searchFocusRequest`; the actual focus call has to happen here
	// because this component owns the input element. `select()` mirrors the
	// browser's own Ctrl+F convention — typing immediately replaces the old
	// query instead of appending to it. Guarding on 0 keeps the first mount
	// from auto-focusing the field, and the `searchInput` read keeps the
	// effect correct if the shortcut was pressed before the store was ready
	// (the field only renders once `appStore.ready` is true).
	$effect(() => {
		if (appStore.searchFocusRequest === 0) return;
		searchInput?.focus();
		searchInput?.select();
	});

	// code review M1/M2 fix round: subscribe before reading the initial value
	// (not the other way around) so a resize landing in the gap between the
	// two calls is still captured by the initial isMaximized() read rather
	// than silently missed; `cancelled` guards the listener-registration
	// promise against resolving after this effect has already been torn
	// down, which previously could leave `onResized`'s handler subscribed
	// with no way to unlisten it.
	$effect(() => {
		let cancelled = false;
		let unlisten: (() => void) | undefined;
		tauriWindow
			.onResized(async () => {
				maximized = await tauriWindow.isMaximized();
			})
			.then((stop) => {
				if (cancelled) {
					stop();
				} else {
					unlisten = stop;
				}
			});
		tauriWindow.isMaximized().then((value) => {
			if (!cancelled) maximized = value;
		});
		return () => {
			cancelled = true;
			unlisten?.();
		};
	});

	function handleMinimize() {
		tauriWindow.minimize();
	}

	function handleToggleMaximize() {
		tauriWindow.toggleMaximize();
	}

	function handleClose() {
		tauriWindow.close();
	}
</script>

<!--
	code review M1/M2 fix round:
	- data-tauri-drag-region="deep" (not bare) so any empty descendant space
	  within a zone counts as drag region too, not just the literal <header>
	  background — matches components.md's Title Bar Behavior ("the empty
	  space in each zone... is the window's drag region"). Verified against
	  Tauri's actual injected script (tauri/src/window/scripts/drag.js,
	  isDragRegion()): bare/"true" only matches when the attributed element
	  itself is the click target; "deep" matches any descendant, while a
	  clickable descendant (button/input) without its own attribute still
	  blocks the drag before the walk ever reaches the header — so Button/
	  input stay fully clickable either way.
	- No custom dblclick handler: that same script already invokes
	  `internal_toggle_maximize` natively on any double-click landing in a
	  valid drag region (Linux/Windows path, in the mousedown handler itself).
	  A separate `ondblclick` here previously fired *in addition* to that
	  native invoke — the browser's dblclick event synthesis is independent
	  of `stopImmediatePropagation()` on the earlier mousedown — so one
	  double-click was toggling maximize twice and visibly doing nothing.
-->
<header
	class="titlebar"
	class:tools-left={settingsStore.sidebarPosition === "left"}
	data-tauri-drag-region="deep"
>
	<!-- Settings/Add-project/search/sidebar-toggle all need the project store
	     to have finished loading, or act on the sidebar, neither of which
	     exists yet at the migration prompt / initial-load moment — same
	     reachability as today (these lived in Sidebar.svelte, which was
	     never rendered before that point). Window controls (right zone,
	     below) are the one part of this bar that must work regardless of
	     load state, since they replace the native decorations a not-yet-ready
	     window used to get for free. -->
	{#if appStore.ready}
		<div class="zone zone-left">
			<Button variant="ghost" size="icon" ariaLabel="Settings" tooltip="Settings" onclick={() => (settingsOpen = true)}>⚙</Button>
			<Button variant="ghost" tooltip="Add project" onclick={() => (addFormOpen = true)}>
				<!-- v3.15: below 720px the words collapse to a visually-hidden label
				     (not display:none) so the "+" stays and the accessible name is
				     still "+ Add project" at every width. -->
				<span class="add-text">+ <span class="add-label">Add project</span></span>
			</Button>
			{#if remoteStore.status.enabled}
				<!-- FR-24: never on without this being visible. -->
				<Button
					variant="ghost"
					tooltip="Remote access is on. Click for settings."
					ariaLabel={`Remote access is on, ${remoteStore.connectedCount} connected`}
					onclick={() => {
						settingsCategory = "remote";
						settingsOpen = true;
					}}
				>
					<span class="remote-on">Remote on · {remoteStore.connectedCount}</span>
				</Button>
			{/if}
		</div>

		<div class="zone zone-center" role="group" aria-label="Sidebar tools">
			<!-- v3.7 settles the v2.8 "unspecified — review needed" note in favour
			     of this being the Title Bar's own bespoke field, not the `Input`
			     component (Input's always-visible label line doesn't fit inside
			     --titlebar-height; a labelless/compact Input mode would widen a
			     component five forms depend on for one 36px exception). It is
			     token-faithful to Input's surface/border/radius/focus states,
			     and its accessible name comes from aria-label. The ✕ clear
			     control sits inside this same box and exists only while
			     something is clearable (components.md, Search field & clear
			     control). -->
			<div class="search-field">
				<input
					class="search-input"
					type="text"
					placeholder="Search projects…"
					aria-label="Search projects"
					bind:this={searchInput}
					bind:value={appStore.search}
					onkeydown={handleSearchKeydown}
					onfocus={() => (searchFocused = true)}
					onblur={() => (searchFocused = false)}
					role="combobox"
					aria-expanded={dropdownOpen}
					aria-controls={dropdownOpen ? "search-listbox" : undefined}
					aria-autocomplete="list"
					aria-activedescendant={activeOptionId}
					autocomplete="off"
				/>
				{#if narrowed}
					<!-- v3.13: the visible "3/24" is decorative for assistive tech; the
					     polite live region carries the spoken form so typing announces
					     the new count without re-reading the whole field. -->
					<span class="search-count" role="status">
						<span aria-hidden="true">{countPending ? "…" : matchCount}/{totalCount}</span>
						<span class="sr-only">{countPending ? "Checking git status" : `${matchCount} of ${totalCount} projects`}</span>
					</span>
				{/if}
				{#if clearable}
					<button
						type="button"
						class="search-clear"
						use:tooltip={clearLabel}
						aria-label={clearLabel}
						onclick={clearSearchAndFilter}
					>✕</button>
				{/if}
				{#if dropdownOpen}
					<!-- v3.19: options use mousedown+preventDefault so the input keeps focus
					     (blur would close the list before the click lands). -->
					<div class="search-dropdown" data-tauri-drag-region="false">
					<ul class="search-list" id="search-listbox" role="listbox" aria-label="Matching projects">
						{#each shown as project, i (project.id)}
							<!-- svelte-ignore a11y_click_events_have_key_events -- keyboard path is the combobox input (arrows/Enter) -->
							<li
								id={`search-opt-${i}`}
								class="search-option"
								class:active={i === activeIndex}
								role="option"
								aria-selected={i === activeIndex}
								onmousedown={(e) => e.preventDefault()}
								onmousemove={() => (activeIndex = i)}
								onclick={() => chooseSuggestion(project)}
							>
								<span class="opt-name">{#each splitMatches(project.name, appStore.search) as seg}{#if seg.match}<mark>{seg.text}</mark>{:else}{seg.text}{/if}{/each}</span>
								<span class="opt-path">{project.path}</span>
							</li>
						{/each}
					</ul>
					<!-- Notes sit outside the listbox, which may own only options. -->
					{#if shown.length === 0}
						<div class="search-note">No matching projects.</div>
					{:else if suggestions.length > shown.length}
						<div class="search-note" aria-hidden="true">+{suggestions.length - shown.length} more</div>
					{/if}
					</div>
				{/if}
			</div>
			<Button
				variant="ghost"
				size="icon"
				ariaLabel="Sidebar"
				ariaExpanded={!appStore.sidebarHidden}
				tooltip={withShortcut(appStore.sidebarHidden ? "Show sidebar" : "Hide sidebar", "sidebar.toggle")}
				onclick={() => appStore.toggleSidebar()}
			>
				<!-- v2.9: sidebar-panel glyph replaces the hamburger (☰), and unlike the
				     hamburger it's now state-dependent again — outline "collapse" when
				     shown (clicking hides it), filled "expand" when hidden (clicking
				     shows it) — closer to the v1.4 direction-flipping precedent than the
				     v1.7 single-glyph one, but swapping icon *style* (outline/filled)
				     rather than arrow *direction*, so it stays independent of
				     settingsStore.sidebarPosition the same way v1.7's hamburger was. -->
				{#if appStore.sidebarHidden}
					<svg
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="currentColor"
						aria-hidden="true"
						focusable="false"
					>
						<path
							d="M18 3a3 3 0 0 1 2.995 2.824l.005 .176v12a3 3 0 0 1 -2.824 2.995l-.176 .005h-12a3 3 0 0 1 -2.995 -2.824l-.005 -.176v-12a3 3 0 0 1 2.824 -2.995l.176 -.005h12zm-3 2h-9a1 1 0 0 0 -.993 .883l-.007 .117v12a1 1 0 0 0 .883 .993l.117 .007h9v-14zm-5.387 4.21l.094 .083l2 2a1 1 0 0 1 .083 1.32l-.083 .094l-2 2a1 1 0 0 1 -1.497 -1.32l.083 -.094l1.292 -1.293l-1.292 -1.293a1 1 0 0 1 -.083 -1.32l.083 -.094a1 1 0 0 1 1.32 -.083z"
						/>
					</svg>
				{:else}
					<svg
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
						focusable="false"
					>
						<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z" />
						<path d="M15 4v16" />
						<path d="M9 10l2 2l-2 2" />
					</svg>
				{/if}
			</Button>
			<!-- v3.22: "active terminals only" is the most-used filter, so it gets its
			     own toggle button instead of a menu item. Constant name + aria-pressed
			     (v3.11 rule); pressed = primary wash + primary bar, see .active-toggle. -->
			<span class="active-toggle" class:pressed={appStore.sidebarFilters.active}>
				<Button
					variant="ghost"
					size="icon"
					ariaLabel="Active terminals only"
					ariaPressed={appStore.sidebarFilters.active}
					tooltip={withShortcut(
						appStore.sidebarFilters.active ? "Show all projects" : "Show only projects with open terminals",
						"sidebar.toggleActive",
					)}
					onclick={() => appStore.toggleFilter("active")}
				>
					{#if appStore.sidebarFilters.active}
						<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
							<path d="M19 4a3 3 0 0 1 3 3v10a3 3 0 0 1 -3 3h-14a3 3 0 0 1 -3 -3v-10a3 3 0 0 1 3 -3zm-12.293 5.293a1 1 0 0 0 -1.414 1.414l1.293 1.293l-1.293 1.293a1 1 0 1 0 1.414 1.414l2 -2a1 1 0 0 0 0 -1.414zm5.293 4.707h-2a1 1 0 0 0 0 2h2a1 1 0 0 0 0 -2z" />
						</svg>
					{:else}
						<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
							<path d="M3 7a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z" />
							<path d="M7 10l2 2l-2 2" />
							<path d="M12 14h3" />
						</svg>
					{/if}
				</Button>
			</span>
			<!-- v3.18 (was the v3.5 active-only toggle): the funnel opens a menu of
			     combinable filters. Funnel glyph = "filter" (outline while nothing is
			     filtered, filled while any filter is on — v2.9's outline/filled state
			     convention), plus the primary dot. The menu is anchored to this
			     wrapper (Menu's anchored variant positions against the nearest
			     position:relative ancestor). -->
			<span class="filter-wrap" class:filtering={appStore.menuFilterActive}>
				<Button
					variant="ghost"
					size="icon"
					ariaLabel="Filter projects"
					ariaHasPopup="menu"
					ariaExpanded={filterMenuOpen}
					tooltip={filterCount > 0 ? `Filter projects (${filterCount} on)` : "Filter projects"}
					onclick={openFilterMenu}
				>
					{#if appStore.menuFilterActive}
						<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
							<path d="M3 4a1 1 0 0 1 1 -1h16a1 1 0 0 1 1 1v2.172a2 2 0 0 1 -.586 1.414l-5.414 5.414v6a1 1 0 0 1 -.553 .894l-4 2a1 1 0 0 1 -1.447 -.894v-8l-5.414 -5.414a2 2 0 0 1 -.586 -1.414z" />
						</svg>
					{:else}
						<svg
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
							focusable="false"
						>
							<path d="M3 4a1 1 0 0 1 1 -1h16a1 1 0 0 1 1 1v2.172a2 2 0 0 1 -.586 1.414l-5.414 5.414v6a1 1 0 0 1 -.553 .894l-4 2a1 1 0 0 1 -1.447 -.894v-8l-5.414 -5.414a2 2 0 0 1 -.586 -1.414z" />
						</svg>
					{/if}
				</Button>
				<Menu open={filterMenuOpen} items={filterItems} onClose={() => (filterMenuOpen = false)} />
			</span>
		</div>
	{/if}

	<div class="zone zone-right" class:with-tools={appStore.ready}>
		<Button variant="ghost" size="icon" ariaLabel="Minimize" tooltip="Minimize" onclick={handleMinimize}>
			<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 12h14" /></svg>
		</Button>
		<Button
			variant="ghost"
			size="icon"
			ariaLabel={maximized ? "Restore" : "Maximize"}
			tooltip={maximized ? "Restore" : "Maximize"}
			onclick={handleToggleMaximize}
		>
			<!-- v3.11: SVG, not the ─ □ ❐ ✕ text glyphs — those render from whatever
			     font the system falls back to, so size/weight/alignment drifted
			     from the SVG icons beside them. Same 16px/1.5 stroke convention. -->
			{#if maximized}
				<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 8m0 1a1 1 0 0 1 1 -1h9a1 1 0 0 1 1 1v9a1 1 0 0 1 -1 1h-9a1 1 0 0 1 -1 -1z" /><path d="M16 8v-2a1 1 0 0 0 -1 -1h-9a1 1 0 0 0 -1 1v9a1 1 0 0 0 1 1h2" /></svg>
			{:else}
				<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 5m0 1a1 1 0 0 1 1 -1h12a1 1 0 0 1 1 1v12a1 1 0 0 1 -1 1h-12a1 1 0 0 1 -1 -1z" /></svg>
			{/if}
		</Button>
		<div class="close-slot">
			<Button variant="ghost" size="icon" ariaLabel="Close" tooltip="Close" onclick={handleClose}>
				<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6l-12 12" /></svg>
			</Button>
		</div>
	</div>
</header>

<ProjectFormModal open={addFormOpen} project={undefined} onClose={() => (addFormOpen = false)} />

<SettingsModal open={settingsOpen} bind:category={settingsCategory} onClose={() => (settingsOpen = false)} />

<style>
	.remote-on {
		color: var(--color-warning);
		white-space: nowrap;
	}

	.titlebar {
		position: relative;
		/* Above WindowResizeHandles' top edge/corner handles (z-index: 1,
		   see that component) — both occupy the true window top, and a real
		   button/input must always win the pointer-event fight there over a
		   resize-drag attempt. */
		z-index: 2;
		height: var(--titlebar-height);
		display: flex;
		align-items: center;
		padding: 0 var(--space-3);
		background: var(--color-surface-scrim);
		border-bottom: var(--border-width-sm) solid var(--color-border);
		flex-shrink: 0;
	}

	.zone {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.zone-right {
		margin-left: auto;
	}

	/* v3.8: the search/sidebar-toggle/filter cluster sits at the right, next to
	   the window controls, so the pointer travels least between them. It takes
	   the free space (margin-left: auto) and the window controls follow with a
	   fixed gap; before the store is ready the cluster is absent and
	   .zone-right keeps its own auto margin to stay right-anchored. */
	.zone-center {
		margin-left: auto;
		/* Lets the search field give up width on a narrow window instead of
		   pushing into the left zone (window minWidth is 640px). */
		min-width: 0;
	}

	/* v3.12: the global focus ring (2px outline + 2px offset, design.md §7) needs
	   36px around a 32px icon button, but the bar is exactly --titlebar-height
	   (36px) — the ring's top/bottom 2px were clipped at the window edge. Inside
	   the bar the ring is drawn inset instead: same colour, width and
	   visibility, nothing outside the button's own box. */
	.titlebar :global(.btn:focus-visible) {
		outline-offset: calc(-1 * var(--border-width-md));
	}

	/* v3.10: a primary dot on the filter button while the active-only filter is
	   on — visible even when the sidebar is hidden, where the filled funnel is
	   the only other cue. Decorative; the state is already in the button's
	   accessible state (aria-pressed). */
	/* v3.22: pressed state of the Active-terminals toggle — the same primary
	   wash the sidebar uses for running projects, a primary bar along the
	   bottom edge, and the icon in --color-text (green-600 on the dark surface
	   is only ~3:1, too marginal for a state cue). Pressed also survives hover. */
	.active-toggle {
		position: relative;
		display: inline-flex;
	}

	.active-toggle.pressed :global(.btn) {
		background: var(--color-primary-bg-subtle);
		color: var(--color-text);
	}

	.active-toggle.pressed::after {
		content: "";
		position: absolute;
		left: var(--space-2);
		right: var(--space-2);
		bottom: 0;
		height: var(--border-width-md);
		border-radius: var(--radius-full);
		background: var(--color-primary);
		pointer-events: none;
	}

	.filter-wrap {
		position: relative;
		display: inline-flex;
	}

	.filter-wrap.filtering::after {
		content: "";
		position: absolute;
		top: var(--space-1);
		right: var(--space-1);
		width: var(--space-2);
		height: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-primary);
		pointer-events: none;
	}

	.zone-right.with-tools {
		margin-left: var(--space-3);
	}

	/* v3.16: the tools cluster follows the sidebar's side. With the sidebar on
	   the left it sits right after Settings / + Add project (closest to the
	   panel it controls) and the window controls take the free space instead;
	   the hairline then separates the cluster from the left zone rather than
	   from the window controls. With the sidebar on the right (the rules
	   above) nothing changes. */
	.tools-left .zone-center {
		margin-left: var(--space-3);
	}

	.tools-left .zone-right.with-tools {
		margin-left: auto;
	}

	.tools-left .zone-right.with-tools::before {
		display: none;
	}

	.tools-left .zone-center::before {
		content: "";
		align-self: center;
		width: var(--border-width-sm);
		height: var(--control-height-sm);
		margin-right: var(--space-1);
		background: var(--color-border-strong);
	}

	/* Hairline between the tools cluster and the window controls, so the
	   destructive Close/Minimize group reads as separate from the sidebar
	   controls. Decorative only (aria-hidden by nature: a pseudo-element). */
	.zone-right.with-tools::before {
		content: "";
		align-self: center;
		width: var(--border-width-sm);
		height: var(--control-height-sm);
		margin-right: var(--space-1);
		background: var(--color-border-strong);
	}

	.search-field {
		position: relative;
		/* token-exempt: preferred width (14rem) and floor (6rem) for the compact title-bar search box — it shrinks toward the floor on a narrow window; same category as SettingsModal's .slider-value min-width, no spacing-scale value fits a field-width purpose */
		flex: 0 1 14rem;
		min-width: 6rem;
		height: var(--control-height-sm);
		display: flex;
		align-items: center;
		background: var(--color-surface);
		border: var(--border-width-sm) solid var(--color-border-strong);
		border-radius: var(--radius-sm);
	}

	/* The wrapper is the field visually, so the focus affordance lives here —
	   the input itself is borderless inside it. */
	.search-field:focus-within {
		border-color: var(--color-primary);
	}

	/* v3.13: trailing count inside the field, left of the clear control. Muted
	   --text-xs with tabular figures so the digits don't jitter while typing.
	   Never shrinks — the input gives up width first. */
	.search-count {
		flex-shrink: 0;
		padding: 0 var(--space-1);
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
		white-space: nowrap;
		user-select: none;
	}

	/* v3.19: results dropdown, anchored under the field. Same surface/border/
	   shadow tokens as Menu so floating panels read as one family. */
	.search-dropdown {
		position: absolute;
		top: 100%;
		/* Grows away from the window edge the tools cluster hugs: leftward when
		   the cluster is right-aligned (sidebar on the right), rightward when it
		   follows "+ Add project" (.tools-left). Never runs off-window. */
		right: 0;
		margin: var(--space-1) 0 0;
		padding: var(--space-1);
		z-index: var(--z-dropdown);
		background: var(--color-surface-elevated);
		border: var(--border-width-sm) solid var(--color-border);
		border-radius: var(--radius-md);
		box-shadow: var(--shadow-md);
		/* token-exempt: minimum readable dropdown width when the field shrinks toward its 6rem floor */
		min-width: 16rem;
	}
	.tools-left .search-dropdown {
		left: 0;
		right: auto;
	}
	.search-option {
		display: flex;
		flex-direction: column;
		gap: 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-sm);
		cursor: pointer;
		min-width: 0;
	}
	.search-option.active { background: var(--color-surface); }
	.opt-name { font-size: var(--text-sm); color: var(--color-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.opt-name mark {
		background: var(--color-primary-bg-subtle);
		color: inherit;
		font-weight: var(--weight-semibold);
		border-radius: var(--radius-sm);
	}
	.opt-path {
		font-family: var(--font-family-mono);
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.search-list {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.search-note {
		padding: var(--space-2) var(--space-3);
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	/* v3.15: give the search field room on a narrow window. 720px is the value
	   the withdrawn --bp-sidebar-collapse used; a media query cannot read a
	   custom property, so it is a literal here. */
	@media (max-width: 720px) { /* token-exempt: media queries cannot use var() */
		.add-label {
			position: absolute;
			width: 1px;
			height: 1px;
			margin: -1px;
			overflow: hidden;
			clip: rect(0 0 0 0);
			white-space: nowrap;
		}
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		padding: 0;
		overflow: hidden;
		clip: rect(0 0 0 0);
		white-space: nowrap;
		border: 0;
	}

	.search-input {
		flex: 1;
		min-width: 0;
		height: 100%;
		padding: 0 var(--space-2);
		background: transparent;
		border: none;
		font-size: var(--text-xs);
		color: var(--color-text);
		outline: none;
	}

	/* v3.7 search clear control: owns the field's trailing 24×24 square
	   (--control-height-sm = the field's full inner height), which is
	   design.md §7's minimum hit area. No second box inside a box: only the
	   glyph changes on hover. */
	.search-clear {
		flex-shrink: 0;
		width: var(--control-height-sm);
		height: var(--control-height-sm);
		padding: 0;
		background: transparent;
		border: none;
		border-radius: var(--radius-sm);
		color: var(--color-text-muted);
		font-size: var(--text-sm);
		line-height: 1;
		cursor: pointer;
	}

	.search-clear:hover {
		color: var(--color-text);
	}

	.search-clear:focus-visible {
		outline: 2px solid var(--color-focus);
		outline-offset: -2px;
	}

	/* Scoped override, not a fifth Button variant (components.md Title Bar
	   Do/Don't) — only the close control reddens on hover, matching the
	   near-universal OS convention. Specificity matches Button's own
	   .btn-ghost:hover:not(:disabled) exactly, plus this wrapper class, so it
	   wins regardless of CSS injection order. */
	.close-slot :global(.btn-ghost:hover:not(:disabled)) {
		background: var(--color-danger-bg-subtle);
		color: var(--color-danger);
	}
</style>
