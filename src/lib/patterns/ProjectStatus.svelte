<script lang="ts">
	// Renderless: keeps `appStore.invalidProjectIds` and `appStore.dirtyProjectIds`
	// current (design v3.18). Lives outside `Sidebar` on purpose — the Sidebar is
	// unmounted while hidden, but the Title Bar's filter menu and result count
	// are not, and they read these sets. Mounted once, by the page shell.
	import { appStore } from "$lib/stores/app.svelte";
	import { pathExists } from "$lib/api";
	import { findDirtyProjects } from "$lib/git-dirty";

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

	// "Git changes" filter. Spawning `git` per project is not free, so the pass
	// only runs while that filter is on — and re-runs when the project list
	// changes or the Title Bar's filter menu asks for a refresh (git status goes
	// stale the moment the user commits in a terminal). A generation counter
	// drops the result of a pass that a newer one has superseded.
	let dirtyGeneration = 0;
	let dirtyWasOn = false;
	$effect(() => {
		const on = appStore.sidebarFilters.dirty;
		const projects = appStore.allProjects;
		void appStore.dirtyRefreshRequest;
		if (!on) {
			dirtyGeneration++; // also invalidates a pass still in flight
			dirtyWasOn = false;
			appStore.dirtyChecking = false;
			return;
		}
		// Freshly switched on: the previous pass is hours-old news — drop it so
		// the list can't present it as current while the new pass runs. (A
		// refresh while already on keeps the old ids until the new ones land,
		// which avoids rows flickering away and back.)
		if (!dirtyWasOn) appStore.dirtyProjectIds = new Set();
		dirtyWasOn = true;
		const generation = ++dirtyGeneration;
		appStore.dirtyChecking = true;
		findDirtyProjects(projects).then((ids) => {
			if (generation !== dirtyGeneration) return;
			appStore.dirtyProjectIds = ids;
			appStore.dirtyChecking = false;
		});
	});
</script>
