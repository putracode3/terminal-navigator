<script lang="ts">
	// FR-24 — the page a phone opens (ADR-0019).
	import { onMount, tick, untrack } from "svelte";
	import "./liquid.css";
	import Button from "$lib/components/Button.svelte";
	import RemoteDrawer from "./RemoteDrawer.svelte";
	import RemoteFiles from "./RemoteFiles.svelte";
	import RemoteList from "./RemoteList.svelte";
	import RemoteWorkspace from "./RemoteWorkspace.svelte";
	import { RemoteConnection } from "./connection.svelte";
	import { Uploads, type Place } from "./files.svelte";
	import { panesOf, type RemoteTab } from "./layout";

	const connection = new RemoteConnection();
	const uploads = new Uploads(connection);
	/** Where the files on screen begin; `null` while there are none. */
	let files = $state.raw<Place | null>(null);
	/** The tab on screen, the pane chosen in it, and whether it is alone. */
	let shown = $state<{ tab: string; session: string | null; enlarged: boolean } | null>(null);
	const tab = $derived(connection.tabs.find(({ id }) => id === shown?.tab));
	/** The tab on screen was closed on the computer. */
	let gone = $state(false);
	let menuOpen = $state(false);
	let workspace = $state<RemoteWorkspace>();
	let upright = $state(true);

	const COMPACT = "remote.compactPanes";
	/** Upright, all panes share the screen instead of being scrolled. Kept on
	 *  this phone. */
	let compact = $state(false);
	// A browser may refuse to store anything; then it lasts until the page closes.
	try {
		compact = localStorage.getItem(COMPACT) === "1";
	} catch {}

	function setCompact(on: boolean) {
		compact = on;
		try {
			localStorage.setItem(COMPACT, on ? "1" : "0");
		} catch {}
	}

	$effect(() => {
		if (connection.typing) untrack(() => uploads.resume());
	});

	function showFiles(place: Place) {
		if (upright) menuOpen = false;
		files = place;
	}

	function open(next: RemoteTab, session: string | null) {
		gone = false;
		shown = { tab: next.id, session, enlarged: shown?.tab === next.id && shown.enlarged };
		if (upright) menuOpen = false;
		// Also when it was the chosen one already, but scrolled away.
		tick().then(() => workspace?.showChosen());
	}
	connection.onOpened = (opened, session) => {
		open(opened, session);
		// A new pane is shown beside the others.
		if (session && shown) shown.enlarged = false;
	};

	/** The pane typed into, of a tab that may be gone by now. */
	let last: string | undefined;
	$effect(() => {
		if (tab && shown) last = shown.session ?? panesOf(tab.root)[0].session;
	});

	$effect(() => {
		if (!shown || tab) return;
		gone = connection.phase !== "unpaired" && !(last && connection.closedHere(last));
		shown = null;
		menuOpen = false;
		if (connection.typing) connection.setTyping(false);
	});

	$effect(() => {
		if (!shown) connection.looksAt([]);
	});

	// Not a media query: with the keyboard open the page of an upright phone is
	// wider than it is high.
	onMount(() => {
		const turned = () => {
			const now = !screen.orientation?.type.startsWith("landscape");
			if (now === upright) return;
			upright = now;
			menuOpen = false;
		};
		turned();
		screen.orientation?.addEventListener("change", turned);
		return () => screen.orientation?.removeEventListener("change", turned);
	});

	onMount(() => {
		const begin = () => {
			const secret = new URLSearchParams(location.hash.slice(1)).get("pair");
			// Keep the used code out of the address bar, history and bookmarks.
			if (location.hash) history.replaceState(history.state, "", location.pathname);
			connection.start(secret);
		};
		begin();
		// Scanning with the page already open changes only this part of the
		// address, without loading the page again.
		window.addEventListener("hashchange", begin);
		const wake = () => {
			if (document.visibilityState === "visible" && connection.phase === "unreachable") connection.connect();
		};
		document.addEventListener("visibilitychange", wake);
		return () => {
			window.removeEventListener("hashchange", begin);
			document.removeEventListener("visibilitychange", wake);
			uploads.stop();
			connection.stop();
		};
	});
</script>

<svelte:head>
	<link rel="manifest" href="/remote.webmanifest" />
	<meta name="theme-color" content="#0D0F14" /><!-- token-exempt: --ink-950; browsers do not accept var() here -->
</svelte:head>

<main>
	{#if connection.phase === "unreachable" && connection.tabs.length > 0}
		<p class="liquid offline" role="status">Not connected. Trying again…</p>
	{/if}
	{#if tab && shown}
		<div class="open">
			<RemoteDrawer bind:open={menuOpen} docked={!upright}>
				<RemoteList {connection} current={{ tab: tab.id, session: shown.session }} onOpen={open} onFiles={showFiles} uploading={uploads.summary} />
			</RemoteDrawer>
			{#key tab.id}
				<RemoteWorkspace
					bind:this={workspace}
					{connection}
					{tab}
					{upright}
					{menuOpen}
					{compact}
					onCompact={setCompact}
					bind:chosen={shown.session}
					bind:enlarged={shown.enlarged}
					onMenu={() => (menuOpen = !menuOpen)}
				/>
			{/key}
		</div>
	{:else if connection.phase === "asking"}
		<div class="liquid message">
			<h1>Allow this phone on your computer</h1>
			<p>Terminal Navigator is asking there now.</p>
		</div>
	{:else if connection.phase === "refused"}
		<div class="liquid message">
			<h1>Not connected</h1>
			<p>The request was declined, or the code had expired. Show a new code on your computer and scan it again.</p>
		</div>
	{:else if connection.phase === "unpaired"}
		<div class="liquid message">
			<h1>This phone is not connected yet</h1>
			<p>On your computer, open Settings, Remote access, Connect a phone, and scan the code.</p>
		</div>
	{:else if connection.phase === "checking"}
		<div class="liquid message"><p>Connecting…</p></div>
	{:else if connection.tabs.length + connection.projects.length > 0}
		<div class="list">
			<h1>Terminals</h1>
			{#if gone}<p role="status">The terminal you were looking at was closed on the computer.</p>{/if}
			<RemoteList {connection} onOpen={open} onFiles={showFiles} uploading={uploads.summary} glass />
		</div>
	{:else if connection.phase === "connected"}
		<div class="liquid message"><p>No terminals are open on your computer.</p></div>
	{:else}
		<div class="liquid message">
			<h1>Your computer cannot be reached</h1>
			<p>Check that it is awake, that Terminal Navigator is open with remote access on, and that Tailscale is connected on both.</p>
			<Button variant="secondary" onclick={() => connection.connect()}>Try now</Button>
		</div>
	{/if}
	{#if files && connection.phase !== "unpaired"}
		<RemoteFiles {connection} {uploads} start={files} onClose={() => (files = null)} />
	{/if}
</main>

<style>
	main {
		display: flex;
		flex-direction: column;
		height: 100dvh;
		background: var(--liquid-aurora), var(--color-background);
		color: var(--color-text);
		font-size: var(--text-base);
		line-height: var(--leading-base);
	}

	.open {
		display: flex;
		flex: 1;
		min-height: 0;
	}

	.offline {
		margin: var(--space-2) var(--space-2) 0;
		padding: var(--space-3) var(--space-4);
	}

	.offline::before {
		content: "";
		display: inline-block;
		width: var(--space-2);
		height: var(--space-2);
		margin-right: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-warning);
	}

	.message {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-3);
		margin: auto var(--space-4);
		padding: var(--space-6);
		overflow-y: auto;
	}

	.list {
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
		padding: var(--space-8) var(--space-4) calc(var(--space-6) + env(safe-area-inset-bottom));
		overflow-y: auto;
	}

	p {
		margin: 0;
	}

	h1 {
		font-size: var(--text-xl);
		line-height: var(--leading-xl);
	}

	.list h1 {
		font-size: var(--text-3xl);
		line-height: var(--leading-3xl);
		letter-spacing: var(--tracking-tight);
	}

</style>
