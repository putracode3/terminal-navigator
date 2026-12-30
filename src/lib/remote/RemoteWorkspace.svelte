<script lang="ts">
	// FR-24, FR-29 — one tab of the computer on the phone: its panes, the bar
	// above them and the row of keys below.
	import { flushSync, untrack } from "svelte";
	import Button from "$lib/components/Button.svelte";
	import Icon from "./Icon.svelte";
	import RemoteClose from "./RemoteClose.svelte";
	import RemoteTerminal from "./RemoteTerminal.svelte";
	import TypingKeys from "./TypingKeys.svelte";
	import type { RemoteConnection } from "./connection.svelte";
	import { STACKED, onScreen, paneLabel, panesOf, place, type RemoteTab } from "./layout";

	let { connection, tab, upright, menuOpen, compact, chosen = $bindable(), enlarged = $bindable(), onMenu, onCompact }: {
		connection: RemoteConnection;
		tab: RemoteTab;
		/** The phone is held upright. */
		upright: boolean;
		menuOpen: boolean;
		/** Upright, all panes share the screen; otherwise they are scrolled. */
		compact: boolean;
		/** The pane that gets what is typed; `null` for the first. */
		chosen: string | null;
		/** Only that pane is shown. */
		enlarged: boolean;
		onMenu: () => void;
		onCompact: (on: boolean) => void;
	} = $props();

	/** Lower than a phone on its side, higher than what its keyboard leaves. */
	const SHORT = 220;

	const panes = $derived(panesOf(tab.root));
	const several = $derived(panes.length > 1);
	const active = $derived(chosen ?? panes[0].session);
	/** On its side with the keyboard open there is room for a few lines of one
	 *  terminal, and for nothing else. */
	let height = $state(0);
	const compose = $derived(!upright && connection.typing);
	const short = $derived(compose && height > 0 && height < SHORT);
	let draft = $state("");
	const full = $derived(!several || enlarged || short);
	/** Alone on screen a pane has a caption only for the buttons in it, which
	 *  work while typing is on. */
	const captions = $derived(!short && (!full || connection.typing));
	/** The pane the user is asked about. */
	let toClose = $state<string | null>(null);
	/** Upright, the panes are a column that is scrolled, unless `compact`. The
	 *  one typed into gets all the room the keyboard leaves. */
	const share = $derived(compact ? 100 / panes.length : connection.typing ? 100 : STACKED);
	const placed = $derived(place(tab.root, upright, share));
	const scrolls = $derived(upright && !full && !compact);
	let area: HTMLDivElement;
	let areaHeight = $state(0);
	let areaWidth = $state(0);
	/** In percent of the area's height, like the panes' places. */
	let scrolled = $state(0);
	const seen = $derived(full ? panes.filter((p) => p.session === active) : onScreen(placed, scrolls ? scrolled : 0));
	/** Something the user cannot see now waits for them. */
	const waiting = $derived(
		connection.tabs
			.flatMap((t) => panesOf(t.root))
			.some((pane) => !seen.some((p) => p.session === pane.session) && connection.statusOf(pane) === "blocked"),
	);

	let terminals = $state<Record<string, RemoteTerminal | null>>({});
	let keys = $state<TypingKeys>();

	$effect(() => connection.looksAt(seen.map((p) => p.session)));

	function noteScroll() {
		scrolled = areaHeight ? (area.scrollTop / areaHeight) * 100 : 0;
	}

	/** Scrolls to the chosen pane, unless all of it can be seen. */
	export function showChosen() {
		const chosenPlace = placed.find(({ pane }) => pane.session === active);
		if (!scrolls || !chosenPlace) return;
		// Measured now: right after turning the phone `areaHeight` is the old one.
		const height = area.clientHeight;
		const top = (chosenPlace.top * height) / 100;
		const bottom = top + (chosenPlace.height * height) / 100;
		// A pixel of tolerance: heights are rounded.
		if (top >= area.scrollTop - 1 && bottom <= area.scrollTop + height + 1) return;
		area.scrollTop = top;
	}

	const index = $derived(panes.findIndex((p) => p.session === active));
	const measured = $derived(areaHeight > 0);
	$effect(() => {
		// The width changes when the phone is turned, after `scrolls` does.
		void [index, active, scrolls, share, measured, areaWidth];
		// The keyboard changes the height too. While only reading, the browser's
		// own bar does, and that must not take the user back.
		if (connection.typing) void areaHeight;
		untrack(() => {
			showChosen();
			// Without a scroll event when the column begins at its top again.
			noteScroll();
		});
	});

	// What is typed must not go to another terminal because this one was
	// closed on the computer.
	$effect(() => {
		if (panes.some((p) => p.session === active)) return;
		untrack(() => {
			if (connection.typing && !connection.closedHere(active)) connection.setTyping(false);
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
		flushSync();
		showChosen();
		if (!connection.typing) return;
		keys?.focus();
	}

	/** Into the pane it was asked for in, which is then the one typed into. */
	function paste(session: string, text: string) {
		chosen = session;
		flushSync();
		keys?.paste(text);
		keys?.focus();
	}

	function split(session: string) {
		connection.splitPane(session);
		// The new pane is typed into, and only a tap can open the keyboard.
		keys?.focus();
	}

	function toggleTyping() {
		connection.setTyping(!connection.typing);
		if (!connection.typing) return;
		// Now, not after the next frame: the keyboard opens only during a tap.
		flushSync();
		keys?.focus();
	}

	function enlarge(session: string) {
		chosen = session;
		enlarged = true;
	}
</script>

<div class="workspace" class:typing={connection.typing} class:compose class:short bind:clientHeight={height}>
	<div class="area" class:full={full && !captions} class:scrolls bind:this={area} bind:clientHeight={areaHeight} bind:clientWidth={areaWidth} onscroll={noteScroll}>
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
					framed={captions}
					grip={scrolls}
					alone={full}
					active={pane.session === active}
					{short}
					onTap={() => tap(pane.session)}
					onPaste={(text) => paste(pane.session, text)}
					onSplit={() => split(pane.session)}
					onEnlarge={() => enlarge(pane.session)}
					onClose={() => (toClose = pane.session)}
				/>
			</div>
		{/each}
	</div>
	{#if !short}
	<!-- Keeps the focus, and with it the phone's keyboard, where it is. -->
	<header role="toolbar" aria-label="Terminal" tabindex="-1" onmousedown={(e) => connection.typing && e.preventDefault()}>
		<div class="liquid title">
			<Button variant="ghost" ariaLabel={waiting ? "Terminals, one needs you" : "Terminals"} ariaExpanded={menuOpen} onclick={onMenu}>
				<span class="menu" class:waiting><Icon name="menu" /></span>
			</Button>
			<h1>{several && full ? paneLabel(tab, active) : tab.name}</h1>
		</div>
		<div class="liquid tools">
			{#if several && enlarged}
				<Button ariaLabel="Show all panes" onclick={() => (enlarged = false)}><Icon name="shrink" /></Button>
			{:else if several && upright}
				<Button variant={compact ? "primary" : "ghost"} ariaLabel="Fit all panes on the screen" ariaPressed={compact} onclick={() => onCompact(!compact)}><Icon name="rows" /></Button>
			{/if}
			<Button variant={connection.typing ? "primary" : "ghost"} ariaPressed={connection.typing} onclick={toggleTyping}>Type</Button>
				<Button variant="ghost" ariaLabel="Smaller text" onclick={() => terminals[active]?.zoom(-1)}>A−</Button>
				<Button variant="ghost" ariaLabel="Larger text" onclick={() => terminals[active]?.zoom(1)}>A+</Button>
				<Button
					variant={connection.fitted(active) ? "primary" : "ghost"}
					ariaPressed={connection.typing ? connection.fitted(active) : undefined}
					onclick={() => terminals[active]?.toggleFit()}>Fit</Button
				>
		</div>
	</header>
	{/if}
	{#if connection.typing}
		<TypingKeys
			bind:this={keys}
			bind:draft
			{compose}
			target={paneLabel(tab, active)}
			send={(data) => {
				showChosen();
				terminals[active]?.send(data);
			}}
			modes={() => terminals[active]!.modes()}
		/>
	{/if}
	{#if toClose && connection.typing && panes.some((p) => p.session === toClose)}
		<RemoteClose
			label={paneLabel(tab, toClose)}
			onAnswer={(yes) => {
				if (yes && toClose) connection.closePane(toClose);
				toClose = null;
			}}
		/>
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

	/* A finger in a terminal goes through its history, one on a caption
	   scrolls the column. */
	.area.scrolls {
		overflow: hidden auto;
		overscroll-behavior: contain;
		scroll-snap-type: y mandatory;
	}

	.scrolls .place {
		scroll-snap-align: start;
	}

	@media (prefers-reduced-motion: no-preference) {
		/* Not while typing: the keyboard is sliding too. */
		.workspace:not(.typing) .scrolls {
			scroll-behavior: smooth;
		}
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

	/* The row of keys sits closer to the edge here. */
	.compose .area {
		bottom: calc(var(--bar-height) - var(--space-1) + env(safe-area-inset-bottom));
	}

	.compose .area.full {
		bottom: 0;
		--clear-bottom: calc(var(--bar-height) - var(--space-1) + env(safe-area-inset-bottom));
	}

	/* Too little to let text run on beneath the keys, and all of it would lie
	   on the page's light, where coloured text is hard to read. */
	.short .area.full {
		background: var(--color-background);
		bottom: calc(var(--bar-height) - var(--space-2) + env(safe-area-inset-bottom));
		--clear-top: var(--space-1);
		--clear-bottom: 0px;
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
		/* Its place may be below the screen, and would let the page scroll. */
		top: 0 !important;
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
