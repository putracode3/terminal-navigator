<script lang="ts">
	// FR-24, FR-29 — one tab of the computer on the phone: its panes, the bar
	// above them and the row of keys below.
	import { flushSync, untrack } from "svelte";
	import Button from "$lib/components/Button.svelte";
	import RemoteTerminal from "./RemoteTerminal.svelte";
	import TypingKeys from "./TypingKeys.svelte";
	import type { RemoteConnection } from "./connection.svelte";
	import { paneLabel, panesOf, place, type RemoteTab } from "./layout";

	let { connection, tab, upright, menuOpen, chosen = $bindable(), enlarged = $bindable(), onMenu }: {
		connection: RemoteConnection;
		tab: RemoteTab;
		/** The phone is held upright. */
		upright: boolean;
		menuOpen: boolean;
		/** The pane that gets what is typed; `null` for the first. */
		chosen: string | null;
		/** Only that pane is shown. */
		enlarged: boolean;
		onMenu: () => void;
	} = $props();

	const panes = $derived(panesOf(tab.root));
	const several = $derived(panes.length > 1);
	const active = $derived(chosen ?? panes[0].session);
	const full = $derived(!several || enlarged);
	const placed = $derived(place(tab.root, upright));
	/** Something the user cannot see now waits for them. */
	const waiting = $derived(
		connection.tabs
			.flatMap((t) => panesOf(t.root))
			.some((pane) => !(panes.some((p) => p.session === pane.session) && (!full || pane.session === active)) && connection.statusOf(pane) === "blocked"),
	);

	let terminals = $state<Record<string, RemoteTerminal | null>>({});
	let keys = $state<TypingKeys>();

	$effect(() => connection.looksAt(full ? [active] : panes.map((p) => p.session)));

	// What is typed must not go to another terminal because this one was
	// closed on the computer.
	$effect(() => {
		if (panes.some((p) => p.session === active)) return;
		untrack(() => {
			if (connection.typing) connection.setTyping(false);
			chosen = null;
			enlarged = false;
		});
	});

	let before: string | undefined;
	$effect(() => {
		const now = active;
		untrack(() => {
			if (before && before !== now) {
				keys?.clear();
				if (connection.fitted(before)) connection.fit(before, null);
			}
			before = now;
		});
	});

	function tap(session: string) {
		chosen = session;
		if (several && upright) enlarged = true;
		if (!connection.typing) return;
		flushSync();
		keys?.focus();
	}

	function toggleTyping() {
		connection.setTyping(!connection.typing);
		if (!connection.typing) return;
		// Beside or above others there is no room for it and the keyboard.
		if (several && upright) enlarged = true;
		// Now, not after the next frame: the keyboard opens only during a tap.
		flushSync();
		keys?.focus();
	}

	function toggleEnlarged() {
		chosen = active;
		enlarged = !enlarged;
	}
</script>

<div class="workspace" class:typing={connection.typing}>
	<div class="area" class:full>
		{#each placed as { pane, left, top, width, height } (pane.session)}
			{@const only = full && pane.session === active}
			<div
				class="place"
				class:only
				class:hidden={full && !only}
				style:left="{left}%"
				style:top="{top}%"
				style:width="{width}%"
				style:height="{height}%"
			>
				<RemoteTerminal
					bind:this={terminals[pane.session]}
					{connection}
					session={pane.session}
					label={paneLabel(tab, pane.session)}
					status={connection.statusOf(pane)}
					framed={!full}
					active={pane.session === active}
					onTap={() => tap(pane.session)}
				/>
			</div>
		{/each}
	</div>
	<!-- Keeps the focus, and with it the phone's keyboard, where it is. -->
	<header role="toolbar" aria-label="Terminal" tabindex="-1" onmousedown={(e) => connection.typing && e.preventDefault()}>
		<div class="liquid title">
			<Button variant="ghost" ariaLabel={waiting ? "Terminals, one needs you" : "Terminals"} ariaExpanded={menuOpen} onclick={onMenu}>
				<span class="menu" class:waiting>☰</span>
			</Button>
			<h1>{several && full ? paneLabel(tab, active) : tab.name}</h1>
		</div>
		<div class="liquid tools">
			{#if several}
				<Button variant={enlarged ? "primary" : "ghost"} ariaLabel="Enlarge one pane" ariaPressed={enlarged} onclick={toggleEnlarged}>⤢</Button>
			{/if}
			<Button variant={connection.typing ? "primary" : "ghost"} ariaPressed={connection.typing} onclick={toggleTyping}>Type</Button>
			{#if full || !upright}
				<Button variant="ghost" ariaLabel="Smaller text" onclick={() => terminals[active]?.zoom(-1)}>A−</Button>
				<Button variant="ghost" ariaLabel="Larger text" onclick={() => terminals[active]?.zoom(1)}>A+</Button>
				<Button
					variant={connection.fitted(active) ? "primary" : "ghost"}
					ariaPressed={connection.typing ? connection.fitted(active) : undefined}
					onclick={() => terminals[active]?.toggleFit()}>Fit</Button
				>
			{/if}
		</div>
	</header>
	{#if connection.typing}
		<TypingKeys bind:this={keys} send={(data) => terminals[active]?.send(data)} modes={() => terminals[active]!.modes()} />
	{/if}
</div>

<style>
	.workspace {
		/* A floating bar: 44px controls, --space-1 inside, --space-2 outside. */
		--bar-height: calc(var(--space-1) * 13 + var(--space-2) * 2);
		position: relative;
		flex: 1;
		min-width: 0;
		min-height: 0;
	}

	/* Several panes stay clear of the bars; one alone runs on beneath them. */
	.area {
		position: absolute;
		inset: var(--bar-height) var(--space-1) calc(var(--space-1) + env(safe-area-inset-bottom));
	}

	.typing .area {
		bottom: calc(var(--bar-height) + env(safe-area-inset-bottom));
	}

	.area.full {
		inset: 0;
		--clear-top: var(--bar-height);
		--clear-bottom: calc(var(--space-2) + env(safe-area-inset-bottom));
	}

	.typing .area.full {
		--clear-bottom: calc(var(--bar-height) + env(safe-area-inset-bottom));
	}

	.place {
		position: absolute;
		box-sizing: border-box;
		padding: calc(var(--space-1) / 2);
	}

	.only {
		/* Over the place it has among the others. */
		left: 0 !important;
		top: 0 !important;
		width: 100% !important;
		height: 100% !important;
		padding: 0;
	}

	/* Not display: none, where xterm.js cannot measure its letters. */
	.hidden {
		visibility: hidden;
	}

	header {
		position: absolute;
		inset: var(--space-2) var(--space-2) auto;
		z-index: var(--z-sticky);
		display: flex;
		justify-content: space-between;
		gap: var(--space-2);
		/* Between the two pieces of glass the terminal can be touched. */
		pointer-events: none;
	}

	header > div {
		display: flex;
		align-items: center;
		padding: var(--space-1);
		pointer-events: auto;
	}

	.title {
		min-width: 0;
		padding-right: var(--space-4);
	}

	.tools {
		flex: none;
	}

	.tools :global(.btn) {
		padding: 0 var(--space-2);
	}

	.menu {
		position: relative;
	}

	.waiting::after {
		content: "";
		position: absolute;
		top: 0;
		right: calc(var(--space-2) * -1);
		width: var(--space-2);
		height: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-warning);
	}

	h1 {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-base);
		line-height: var(--leading-base);
	}
</style>
