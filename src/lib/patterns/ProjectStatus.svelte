<script lang="ts">
	// Renderless: keeps `appStore.invalidProjectIds`, `projectBranches` and
	// `dirtyProjectIds` current (design v3.18, v3.34). Lives outside `Sidebar` on purpose — the Sidebar is
	// unmounted while hidden, but the Title Bar's filter menu and result count
	// are not, and they read these sets. Mounted once, by the page shell.
	import { untrack } from "svelte";
	import { appStore } from "$lib/stores/app.svelte";
	import { programStatus } from "$lib/stores/program-status.svelte";
	import { terminalStore } from "$lib/stores/terminal.svelte";
	import { pathExists } from "$lib/api";
	import { findDirtyProjects } from "$lib/git-dirty";
	import { readBranches, refreshGitSoon } from "$lib/project-git";

	// FR-01 edge case: a project's folder may have moved/been deleted since
	// it was added. Re-check whenever the project list changes. Uses
	// `allProjects` (every project regardless of folder membership, FR-11) —
	// path validity doesn't care where in the tree a project sits.
	$effect(() => {
		const projects = appStore.allProjects;
		Promise.all(projects.map((p) => pathExists(p.path).then((exists) => [p.id, exists] as const))).then(
			(results) => {
				appStore.invalidProjectIds = new Set(results.filter(([, exists]) => !exists).map(([id]) => id));
			},
		);
	});

	// v3.34: the branch on each row. Read from a file, no `git` involved.
	let branchGeneration = 0;
	function updateBranches(projects = appStore.allProjects) {
		const generation = ++branchGeneration;
		readBranches(projects).then((branches) => {
			if (generation === branchGeneration) appStore.projectBranches = branches;
		});
	}
	$effect(() => updateBranches(appStore.allProjects));

	// Which projects have uncommitted changes. Spawning `git` per project is not
	// free, so a pass covers all of them only while the "Git changes" filter is
	// on, and otherwise those with an open terminal (ADR-0016). It re-runs when
	// that set changes, or on request (git status goes stale the moment the user
	// commits in a terminal). A generation counter drops the result of a pass
	// that a newer one has superseded.
	const openIds = $derived([...new Set(terminalStore.tabs.map((t) => t.projectId))].sort().join("\n"));
	let dirtyGeneration = 0;
	let dirtyWasOn = false;
	$effect(() => {
		const on = appStore.sidebarFilters.dirty;
		const projects = appStore.allProjects;
		void appStore.dirtyRefreshRequest;
		const generation = ++dirtyGeneration;
		// Freshly switched on: ids from before are old news — drop them so the
		// list can't present them as current while the new pass runs. (A refresh
		// while already on keeps the old ids until the new ones land, which
		// avoids rows flickering away and back.)
		if (on && !dirtyWasOn) appStore.dirtyProjectIds = new Set();
		dirtyWasOn = on;
		appStore.dirtyChecking = on;
		const open = on ? [] : openIds.split("\n");
		findDirtyProjects(on ? projects : projects.filter((p) => open.includes(p.id))).then((ids) => {
			if (generation !== dirtyGeneration) return;
			appStore.dirtyProjectIds = ids;
			appStore.dirtyChecking = false;
		});
	});

	let shownTabId = terminalStore.activeTabId;
	$effect(() => {
		const tab = terminalStore.activeTab;
		if (!tab || tab.id === shownTabId) return;
		shownTabId = tab.id;
		untrack(() => {
			refreshGitSoon(tab.focusedPaneId);
			programStatus.markSeen();
		});
	});

	/** Something else, such as an editor, may have changed files meanwhile. */
	function onWindowFocus() {
		programStatus.markSeen();
		updateBranches();
		appStore.refreshDirty();
	}
</script>

<svelte:window onfocus={onWindowFocus} />
