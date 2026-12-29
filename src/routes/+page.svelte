<script lang="ts">
	import { onMount } from "svelte";
	import MigrationPrompt from "$lib/patterns/MigrationPrompt.svelte";
	import Sidebar from "$lib/patterns/Sidebar.svelte";
	import TerminalArea from "$lib/patterns/TerminalArea.svelte";
	import TitleBar from "$lib/patterns/TitleBar.svelte";
	import CloseConfirm from "$lib/patterns/CloseConfirm.svelte";
	import RemotePairPrompt from "$lib/patterns/RemotePairPrompt.svelte";
	import ProjectStatus from "$lib/patterns/ProjectStatus.svelte";
	import WindowResizeHandles from "$lib/components/WindowResizeHandles.svelte";
	import { appStore } from "$lib/stores/app.svelte";
	import { terminalStore } from "$lib/stores/terminal.svelte";
	import { settingsStore } from "$lib/stores/settings.svelte";
	import { launchWorkspace } from "$lib/launch";
	import { closeGuard } from "$lib/stores/close-guard.svelte";
	import { remoteStore } from "$lib/stores/remote.svelte";
	import { startCommandNotifications } from "$lib/command-notify";
	import { initStore, openTerminal, errorMessage, isAppError, type ProjectDto } from "$lib/api";

	// FR-13: settings load independently of the project store — must be
	// ready even at the migration prompt (theme/sidebar-position apply
	// without waiting on project data at all).
	// FR-19: the launch decision below needs the `restoreSession` preference,
	// so it waits on this promise (a settings failure just leaves the default,
	// which is "on").
	let settingsReady: Promise<unknown> = Promise.resolve();
	onMount(() => {
		settingsReady = settingsStore.load().catch((err) => console.error("failed to load settings:", err));
	});

	onMount(() => {
		startCommandNotifications().catch((err) => console.error("command notifications unavailable:", errorMessage(err)));
	});

	onMount(() => {
		closeGuard.start().catch((err) => console.error("close question unavailable:", errorMessage(err)));
	});

	let terminalArea = $state<TerminalArea>();

	onMount(() => {
		remoteStore
			.start({
				openProject: handleOpenProject,
				splitPane: (session) => terminalArea?.splitForPhone(session),
				closePane: (session) => terminalArea?.closeForPhone(session),
				closeTab: (tab) => terminalArea?.closeTabForPhone(tab),
			})
			.catch((err) => console.error("remote access unavailable:", errorMessage(err)));
	});

	// ADR-0014: replaces the old unlock-on-submit flow. Resolves directly
	// (no password) unless the data file is still in the pre-ADR-0014
	// encrypted format, in which case `MigrationPrompt` takes over.
	onMount(() => {
		initStore()
			.then(async (entries) => {
				appStore.finishLoading(entries);
				await settingsReady;
				await launchWorkspace().catch((err) => console.error("launch failed:", errorMessage(err)));
			})
			.catch((err) => {
				if (isAppError(err) && err.kind === "needs_migration") {
					appStore.setNeedsMigration();
				} else {
					console.error("failed to load project data:", errorMessage(err));
				}
			});
	});

	/** Always opens a fresh tab for `project`, regardless of whether one is
	 *  already open — FR-08 v1.3's deliberate-duplicate path, reached via
	 *  the sidebar item's Menu ("Open in new tab"). */
	async function forceOpenNewTab(project: ProjectDto) {
		const tab = terminalStore.openTab(project.id, project.name, project.path);
		if (tab.root.type !== "leaf") return; // openTab always creates a single-leaf root
		const sessionId = tab.root.sessionId;
		try {
			await openTerminal(project.id, sessionId);
			terminalStore.setPaneStatus(sessionId, "ready");
		} catch (e) {
			terminalStore.setPaneStatus(sessionId, "error", errorMessage(e));
		}
	}

	/** FR-08 v1.3: left-clicking a sidebar project switches to its
	 *  first-in-order existing tab instead of opening a duplicate; only opens
	 *  a new tab (and spawns its PTY) when this project has none open yet. */
	async function handleOpenProject(project: ProjectDto) {
		const { tab, isNew } = terminalStore.openOrSwitchToTab(project.id, project.name, project.path);
		if (!isNew || tab.root.type !== "leaf") return;
		const sessionId = tab.root.sessionId;
		try {
			await openTerminal(project.id, sessionId);
			terminalStore.setPaneStatus(sessionId, "ready");
		} catch (e) {
			terminalStore.setPaneStatus(sessionId, "error", errorMessage(e));
		}
	}
</script>

<div class="app-root">
	<TitleBar onOpenProject={handleOpenProject} />
	<ProjectStatus />
	<div class="app-below-titlebar">
		{#if appStore.needsMigration}
			<MigrationPrompt />
		{:else if appStore.ready}
			<div
				class="app-shell"
				class:app-shell-reverse={settingsStore.sidebarPosition === "right"}
				data-sidebar-position={settingsStore.sidebarPosition}
			>
				{#if !appStore.sidebarHidden}
					<Sidebar onOpenProject={handleOpenProject} onForceNewTab={forceOpenNewTab} />
				{/if}
				<TerminalArea bind:this={terminalArea} />
			</div>
		{/if}
	</div>
</div>

<RemotePairPrompt />
<CloseConfirm />
<WindowResizeHandles />

<style>
	.app-shell-reverse {
		flex-direction: row-reverse;
	}
</style>
