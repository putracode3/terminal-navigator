<script lang="ts">
	// FR-24, FR-29 — every terminal and project of the computer: the first
	// page, and what is in the drawer.
	import Button from "$lib/components/Button.svelte";
	import Icon from "./Icon.svelte";
	import RemoteClose from "./RemoteClose.svelte";
	import RemoteStatus from "./RemoteStatus.svelte";
	import type { RemoteConnection } from "./connection.svelte";
	import type { Place } from "./files.svelte";
	import { paneLabel, panesOf, type RemoteTab } from "./layout";

	let { connection, current, onOpen, onFiles, uploading = false, glass = false }: {
		connection: RemoteConnection;
		/** What is on screen; without `session`, the first pane of the tab. */
		current?: { tab: string; session: string | null };
		onOpen: (tab: RemoteTab, session: string | null) => void;
		onFiles: (place: Place) => void;
		/** Files are on their way to the computer. */
		uploading?: boolean;
		/** Each group is a piece of glass of its own. */
		glass?: boolean;
	} = $props();

	/** The tab the user is asked about; gone if it was closed meanwhile. */
	let asked = $state<string | null>(null);
	const toClose = $derived(connection.typing ? connection.tabs.find(({ id }) => id === asked) : undefined);
	const ends = $derived(toClose ? panesOf(toClose.root).length : 0);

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
		<div class="heading">
			<h2>{tab.name}</h2>
			<button
				type="button"
				class="close"
				aria-label="Files of {tab.name}"
				onclick={() => onFiles({ pane: (here && current?.session) || panes[0].session })}><Icon name="folder" /></button
			>
			{#if connection.typing}
				<button type="button" class="close" aria-label="Close session {tab.name}" onclick={() => (asked = tab.id)}><Icon name="close" /></button>
			{/if}
		</div>
		<div class="group" class:liquid={glass}>
			{#each panes as { session } (session)}
				{@render row(
					paneLabel(tab, session),
					here && (current?.session ?? panes[0].session) === session,
					() => onOpen(tab, session),
					session,
				)}
			{/each}
		</div>
	</section>
{/each}

<section>
	<div class="heading"><h2>Computer</h2></div>
	<div class="group" class:liquid={glass}>
		<button type="button" class="row" onclick={() => onFiles("home")}>
			<Icon name="folder" />
			<span class="name">Files</span>
			{#if uploading}<span role="status">Uploading…</span>{/if}
		</button>
	</div>
</section>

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

{#if toClose}
	<RemoteClose
		label={toClose.name}
		text={ends > 1 ? `Its ${ends} terminals are closed, and anything still running in them stops.` : undefined}
		action="Close session"
		onAnswer={(yes) => {
			if (yes && toClose) connection.closeTab(toClose);
			asked = null;
		}}
	/>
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

	.heading h2 {
		flex: 1;
	}

	.close {
		display: grid;
		flex: none;
		place-items: center;
		width: calc(var(--space-1) * 11);
		height: calc(var(--space-1) * 11);
		padding: 0;
		border: 0;
		border-radius: var(--radius-full);
		background: transparent;
		color: var(--color-text);
	}

	.close:last-child {
		margin-right: var(--space-2);
	}

	.close:active {
		background: var(--liquid-press);
	}

	.close:focus-visible {
		outline: var(--border-width-md) solid var(--color-text);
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
