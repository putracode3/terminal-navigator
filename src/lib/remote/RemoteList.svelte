<script lang="ts">
	// FR-24, FR-29 — every terminal and project of the computer: the first
	// page, and what is in the drawer.
	import Button from "$lib/components/Button.svelte";
	import RemoteStatus from "./RemoteStatus.svelte";
	import type { RemoteConnection } from "./connection.svelte";
	import { paneLabel, panesOf, type RemoteTab } from "./layout";

	let { connection, current, onOpen, glass = false }: {
		connection: RemoteConnection;
		/** What is on screen; without `session`, all panes of the tab. */
		current?: { tab: string; session: string | null };
		onOpen: (tab: RemoteTab, session: string | null) => void;
		/** Each group is a piece of glass of its own. */
		glass?: boolean;
	} = $props();

	const closed = $derived(connection.projects.filter(({ id }) => !connection.tabs.some((tab) => tab.project === id)));
	const opening = $derived(connection.opening);
	const failed = $derived(opening?.failed ? connection.projects.find(({ id }) => id === opening.project) : undefined);
</script>

{#snippet row(name: string, isCurrent: boolean, onclick: () => void, session?: string)}
	{@const pane = connection.tabs.flatMap((tab) => panesOf(tab.root)).find((p) => p.session === session)}
	<button type="button" class="row" aria-current={isCurrent || undefined} {onclick}>
		<span class="name">{name}</span>
		<RemoteStatus status={pane && connection.statusOf(pane)} />
	</button>
{/snippet}

{#each connection.tabs as tab (tab.id)}
	{@const panes = panesOf(tab.root)}
	{@const here = current?.tab === tab.id}
	<section>
		<h2>{tab.name}</h2>
		<div class="group" class:liquid={glass}>
			{#if panes.length > 1}
				{@render row(`All ${panes.length} panes`, here && !current?.session, () => onOpen(tab, null))}
			{/if}
			{#each panes as { session } (session)}
				{@render row(
					paneLabel(tab, session),
					here && (panes.length === 1 || current?.session === session),
					() => onOpen(tab, panes.length > 1 ? session : null),
					session,
				)}
			{/each}
		</div>
	</section>
{/each}

{#if closed.length > 0}
	<section>
		<div class="heading">
			<h2>Not open</h2>
			<div class="switch" class:liquid={glass}>
				<Button
					variant={connection.typing ? "primary" : "ghost"}
					ariaPressed={connection.typing}
					disabled={connection.phase !== "connected"}
					onclick={() => connection.setTyping(!connection.typing)}>Type</Button
				>
			</div>
		</div>
		<p>
			{connection.typing
				? "Opening one runs its setup commands on your computer."
				: "Turn on Type to open one of these on your computer."}
		</p>
		{#if failed}
			<p class="failed" role="alert">{failed.name} did not open. Check your computer, then try again.</p>
		{/if}
		<div class="group" class:liquid={glass}>
			{#each closed as project (project.id)}
				{@const busy = opening?.project === project.id && !opening.failed}
				<button
					type="button"
					class="row"
					disabled={!connection.typing || (opening !== null && !opening.failed)}
					onclick={() => connection.openProject(project.id)}
				>
					<span class="name">{project.name}</span>
					{#if busy}<span role="status">Opening…</span>{:else if project.folder}<span class="folder">{project.folder}</span>{/if}
				</button>
			{/each}
		</div>
	</section>
{/if}

<style>
	section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	h2 {
		margin: 0 var(--space-4);
		font-size: var(--text-sm);
		line-height: var(--leading-sm);
		overflow-wrap: anywhere;
	}

	.heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.switch {
		padding: var(--space-1);
	}

	p {
		margin: 0 var(--space-4);
		font-size: var(--text-sm);
		line-height: var(--leading-sm);
	}

	.failed {
		font-weight: var(--weight-semibold);
	}

	.group {
		overflow: hidden;
	}

	.row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: calc(var(--space-1) * 13);
		padding: var(--space-3) var(--space-4);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: var(--text-sm);
		text-align: left;
		overflow-wrap: anywhere;
		transition: background-color var(--duration-base) var(--ease-out);
	}

	.row + .row {
		border-top: var(--border-width-sm) solid var(--glass-edge);
	}

	.name {
		flex: 1;
		min-width: 0;
		font-size: var(--text-base);
	}

	.folder {
		max-width: 40%;
	}

	.row:active:not(:disabled) {
		background: var(--liquid-press);
	}

	/* A bar at the edge, not only a lighter fill. */
	.row[aria-current] {
		background: var(--liquid-press);
		box-shadow: inset var(--space-1) 0 0 var(--color-text);
		font-weight: var(--weight-semibold);
	}

	.row:disabled {
		opacity: 0.7;
	}

	.row:focus-visible {
		outline: var(--border-width-md) solid var(--color-text);
		outline-offset: calc(var(--border-width-md) * -2);
		border-radius: var(--radius-lg);
	}
</style>
