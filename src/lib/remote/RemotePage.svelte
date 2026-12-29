<script lang="ts">
	// FR-24 — the page a phone opens (ADR-0019).
	import { onMount } from "svelte";
	import "./liquid.css";
	import Button from "$lib/components/Button.svelte";
	import RemoteTerminal from "./RemoteTerminal.svelte";
	import { RemoteConnection, type RemotePane, type RemoteTab } from "./connection.svelte";

	const connection = new RemoteConnection();
	let open = $state<{ session: string; title: string } | null>(null);

	$effect(() => {
		if (connection.phase === "unpaired") open = null;
	});

	/** Working needs a word here: the row has nothing else to say it with. */
	const STATUS = { blocked: "needs you", error: "failed", done: "done", working: "working", idle: "" };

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
		<p class="liquid offline" role="status">Not connected. Trying again…</p>
	{/if}
	{#if open}
		{#key open.session}
			<RemoteTerminal {connection} session={open.session} title={open.title} onBack={() => (open = null)} />
		{/key}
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
	{:else if connection.tabs.length > 0}
		<div class="list">
			<h1>Terminals</h1>
			{#each connection.tabs as tab, i (i)}
				<section>
					<h2>{tab.name}</h2>
					<div class="liquid panes">
					{#each tab.panes as pane, index (pane.session)}
						{@const status = connection.statusOf(pane)}
						<button
							type="button"
							class="pane"
							onclick={() => (open = { session: pane.session, title: `${tab.name}: ${label(tab, pane, index)}` })}
						>
							<span class="name">{label(tab, pane, index)}</span>
							{#if status && STATUS[status]}<span class="status {status}">{STATUS[status]}</span>{/if}
							<span class="more" aria-hidden="true">›</span>
						</button>
					{/each}
					</div>
				</section>
			{/each}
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

	h2 {
		margin: 0 var(--space-4);
		font-size: var(--text-sm);
		line-height: var(--leading-sm);
	}

	section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.panes {
		overflow: hidden;
	}

	.pane {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		width: 100%;
		min-height: calc(var(--space-1) * 13);
		padding: var(--space-3) var(--space-4);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		overflow-wrap: anywhere;
		transition: background-color var(--duration-base) var(--ease-out);
	}

	.pane + .pane {
		border-top: var(--border-width-sm) solid var(--glass-edge);
	}

	.pane:active {
		background: var(--liquid-press);
	}

	.pane:focus-visible {
		outline: var(--border-width-md) solid var(--color-text);
		outline-offset: calc(var(--border-width-md) * -2);
		border-radius: var(--liquid-radius);
	}

	.name {
		flex: 1;
		min-width: 0;
	}

	/* On glass only --color-text is legible everywhere (design.md §4.8), so
	   the dot has the colour. */
	.status {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex: none;
		font-size: var(--text-sm);
	}

	.status::before {
		content: "";
		width: var(--space-2);
		height: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-primary);
	}

	.blocked {
		font-weight: var(--weight-semibold);
	}

	.blocked::before {
		background: var(--color-warning);
	}

	.error::before {
		background: var(--color-danger);
	}

	.more {
		font-size: var(--text-xl);
	}
</style>
