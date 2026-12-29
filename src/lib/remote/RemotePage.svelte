<script lang="ts">
	// FR-24 — the page a phone opens (ADR-0019).
	import { onMount } from "svelte";
	import Button from "$lib/components/Button.svelte";
	import RemoteTerminal from "./RemoteTerminal.svelte";
	import { RemoteConnection, type RemotePane, type RemoteTab } from "./connection.svelte";

	const connection = new RemoteConnection();
	let open = $state<{ session: string; title: string } | null>(null);

	$effect(() => {
		if (connection.phase === "unpaired") open = null;
	});

	const label = (tab: RemoteTab, pane: RemotePane, index: number) =>
		tab.panes.length > 1 ? `${index + 1}. ${pane.folder}` : pane.folder;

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
			connection.stop();
		};
	});
</script>

<svelte:head>
	<link rel="manifest" href="/remote.webmanifest" />
	<meta name="theme-color" content="#0D0F14" />
</svelte:head>

<main>
	{#if connection.phase === "unreachable" && (open || connection.tabs.length > 0)}
		<p class="offline" role="status">Not connected. Trying again…</p>
	{/if}
	{#if open}
		{#key open.session}
			<RemoteTerminal {connection} session={open.session} title={open.title} onBack={() => (open = null)} />
		{/key}
	{:else if connection.phase === "asking"}
		<div class="message">
			<h1>Allow this phone on your computer</h1>
			<p>Terminal Navigator is asking there now.</p>
		</div>
	{:else if connection.phase === "refused"}
		<div class="message">
			<h1>Not connected</h1>
			<p>The request was declined, or the code had expired. Show a new code on your computer and scan it again.</p>
		</div>
	{:else if connection.phase === "unpaired"}
		<div class="message">
			<h1>This phone is not connected yet</h1>
			<p>On your computer, open Settings, Remote access, Connect a phone, and scan the code.</p>
		</div>
	{:else if connection.phase === "checking"}
		<div class="message"><p>Connecting…</p></div>
	{:else if connection.tabs.length > 0}
		<div class="list">
			<h1>Terminals</h1>
			{#each connection.tabs as tab, i (i)}
				<section>
					<h2>{tab.name}</h2>
					{#each tab.panes as pane, index (pane.session)}
						<button
							type="button"
							class="pane"
							onclick={() => (open = { session: pane.session, title: `${tab.name}: ${label(tab, pane, index)}` })}
						>
							{label(tab, pane, index)}
						</button>
					{/each}
				</section>
			{/each}
		</div>
	{:else if connection.phase === "connected"}
		<div class="message"><p>No terminals are open on your computer.</p></div>
	{:else}
		<div class="message">
			<h1>Your computer cannot be reached</h1>
			<p>Check that it is awake, that Terminal Navigator is open with remote access on, and that Tailscale is connected on both.</p>
			<Button variant="secondary" onclick={() => connection.connect()}>Try now</Button>
		</div>
	{/if}
</main>

<style>
	main {
		display: flex;
		flex-direction: column;
		height: 100dvh;
		background: var(--color-background);
		font-size: var(--text-base);
		line-height: var(--leading-base);
	}

	.offline {
		margin: 0;
		padding: var(--space-2) var(--space-4);
		background: var(--color-surface-elevated);
		color: var(--color-warning);
	}

	.message,
	.list {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-6) var(--space-4);
		overflow-y: auto;
	}

	.message {
		align-items: flex-start;
	}

	p {
		margin: 0;
		color: var(--color-text-muted);
	}

	h1 {
		font-size: var(--text-xl);
		line-height: var(--leading-xl);
	}

	h2 {
		font-size: var(--text-sm);
		line-height: var(--leading-sm);
		color: var(--color-text-muted);
	}

	section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.pane {
		min-height: var(--space-12);
		padding: var(--space-3) var(--space-4);
		border: var(--border-width-sm) solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font: inherit;
		text-align: left;
		overflow-wrap: anywhere;
	}

	.pane:active {
		background: var(--color-surface-elevated);
	}

	.pane:focus-visible {
		outline: var(--border-width-md) solid var(--color-focus);
		outline-offset: var(--border-width-md);
	}
</style>
