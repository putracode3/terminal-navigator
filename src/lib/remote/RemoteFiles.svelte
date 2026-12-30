<script lang="ts">
	// FR-30 — the computer's folders and files, over the whole page.
	import { onMount, tick, untrack } from "svelte";
	import Button from "$lib/components/Button.svelte";
	import Icon from "./Icon.svelte";
	import type { RemoteConnection } from "./connection.svelte";
	import { hasPreview, nameOf, pathIn, reasonOf, shown, sizeText, type Entry, type Failure, type Listing, type Place, type Uploads } from "./files.svelte";

	let { connection, uploads, start, onClose }: {
		connection: RemoteConnection;
		uploads: Uploads;
		start: Place;
		onClose: () => void;
	} = $props();

	let dialog: HTMLDialogElement;
	let picker = $state<HTMLInputElement>()!;
	let listing = $state.raw<Listing | null>(null);
	let failure = $state<Failure | null>(null);
	let loading = $state(false);
	let hidden = $state(false);
	/** Where to look, also again after a failure. */
	// svelte-ignore state_referenced_locally
	let place: Place = start;

	/** The file tapped, and the address of its preview. */
	let file = $state.raw<{ path: string; entry: Entry } | null>(null);
	let preview = $state<string | null>(null);
	let fileFailure = $state<Failure | null>(null);

	const TEXTS: Record<Failure, string> = {
		locked: "Type is off. Turn it on and try again.",
		denied: "Your computer does not allow this.",
		missing: "It is not there any more.",
		offline: "Not connected. Try again.",
		full: "There is not enough room on your computer.",
		failed: "That did not work. Try again.",
	};

	/** Only the newest request may change what is shown. */
	let newest = 0;
	async function browse(next: Place, auto = false) {
		place = next;
		const mine = ++newest;
		loading = true;
		try {
			const found = await connection.browse(next, hidden, auto);
			if (mine !== newest) return;
			// From here on this folder, wherever the terminal goes.
			place = { folder: found.path };
			listing = found;
			failure = null;
		} catch (error) {
			if (mine === newest) failure = reasonOf(error);
		} finally {
			if (mine === newest) loading = false;
		}
	}

	// Locked again, nothing of the computer's files stays on the screen.
	$effect(() => {
		if (connection.typing) untrack(() => void browse(place));
		else {
			newest++;
			listing = null;
			failure = null;
			file = null;
			preview = null;
		}
	});

	/** The end of a long path says more than its beginning. */
	function atEnd(element: HTMLElement, _path: string) {
		// Only then does it have the new text.
		const scroll = () => void tick().then(() => (element.scrollLeft = element.scrollWidth));
		scroll();
		return { update: scroll };
	}

	onMount(() => {
		dialog.showModal();
		uploads.onDone = (folder) => {
			if (folder === listing?.path) void browse({ folder }, true);
		};
		return () => (uploads.onDone = undefined);
	});

	async function choose(entry: Entry) {
		if (!listing) return;
		const path = pathIn(listing.path, entry.name);
		if (entry.folder) return browse({ folder: path });
		file = { path, entry };
		preview = null;
		fileFailure = null;
		if (!hasPreview(entry)) return;
		try {
			const address = await connection.downloadAddress(path);
			if (file?.path === path) preview = address;
		} catch (error) {
			if (file?.path === path) fileFailure = reasonOf(error);
		}
	}

	async function download() {
		if (!file) return;
		fileFailure = null;
		try {
			const link = document.createElement("a");
			link.href = await connection.downloadAddress(file.path);
			link.download = file.entry.name;
			link.click();
		} catch (error) {
			fileFailure = reasonOf(error);
		}
	}

	function picked() {
		if (listing && picker.files) uploads.add(listing.path, picker.files);
		// So that the same file can be chosen again.
		picker.value = "";
	}

	/** Android's Back and Escape: from a file to its folder, then out. */
	function cancel(event: Event) {
		// A file picker closed without a choice says "cancel" too.
		if (event.target !== dialog) return;
		event.preventDefault();
		if (file) file = null;
		else close();
	}

	function close() {
		// Gives the focus back to what had it.
		dialog.close();
		onClose();
	}

	const about = ({ folder, size, modified }: Entry) =>
		[folder ? "" : sizeText(size), modified ? new Date(modified * 1000).toLocaleDateString(undefined, { dateStyle: "medium" }) : ""]
			.filter(Boolean)
			.join(" · ");
</script>

<dialog bind:this={dialog} aria-labelledby="files-title" oncancel={cancel}>
	<header>
		{#if file}
			<Button variant="ghost" ariaLabel="Back to the folder" onclick={() => (file = null)}><Icon name="left" /></Button>
		{:else if listing?.parent}
			{@const parent = listing.parent}
			<Button variant="ghost" ariaLabel="Folder above" onclick={() => browse({ folder: parent })}><Icon name="up" /></Button>
		{/if}
		<div class="title">
			<h1 id="files-title">{file ? shown(file.entry.name) : listing ? shown(nameOf(listing.path)) : "Files"}</h1>
			{#if !file && listing}<p class="path" use:atEnd={listing.path}>{shown(listing.path)}</p>{/if}
		</div>
		<Button variant="ghost" ariaLabel="Close files" onclick={close}><Icon name="close" /></Button>
	</header>

	{#if !connection.typing}
		<div class="message">
			<p>Turn on Type to see the files on your computer.</p>
			<Button disabled={connection.phase !== "connected"} onclick={() => connection.setTyping(true)}>Type</Button>
		</div>
	{:else if file}
		<div class="file">
			{#if preview}
				<img src={preview} alt="Preview of {shown(file.entry.name)}" onerror={() => (preview = null)} />
			{/if}
			<p>{about(file.entry)}</p>
			{#if fileFailure}<p class="failed" role="alert">{TEXTS[fileFailure]}</p>{/if}
			<Button onclick={download}>Download</Button>
		</div>
	{:else}
		<div class="tools">
			<Button variant="secondary" disabled={!listing} onclick={() => picker.click()}><Icon name="upload" />Upload</Button>
			<Button
				variant={hidden ? "primary" : "ghost"}
				ariaPressed={hidden}
				ariaLabel="Show hidden files"
				onclick={() => {
					hidden = !hidden;
					void browse(place);
				}}>Hidden</Button
			>
			<span role="status">{loading ? "Loading…" : ""}</span>
		</div>
		<input bind:this={picker} type="file" multiple hidden aria-label="Files to upload" onchange={picked} />
		{#if failure}
			<div class="message">
				<p class="failed" role="alert">{TEXTS[failure]}</p>
				<Button variant="secondary" onclick={() => browse(place)}>Try again</Button>
			</div>
		{/if}
		{#if listing}
			<ul class="entries">
				{#each listing.entries as entry (entry.name)}
					<li>
						<button type="button" onclick={() => choose(entry)}>
							<Icon name={entry.folder ? "folder" : "file"} />
							<span class="name">{shown(entry.name)}</span>
							<span class="about">{about(entry)}</span>
						</button>
					</li>
				{:else}
					<li class="empty">This folder is empty.</li>
				{/each}
				{#if listing.more}<li class="empty">{listing.more} more are not shown.</li>{/if}
			</ul>
		{/if}
	{/if}

	{#if uploads.list.length > 0}
		<ul class="uploads" aria-label="Uploads">
			{#each uploads.list as { id, name, sent, state, file: { size } } (id)}
				<li>
					<div class="upload">
						<span class="name">{name}</span>
						{#if state === "sending"}
							<progress aria-label="Uploading {name}" max={size || 1} value={sent}></progress>
						{:else}
							<span class:failed={state !== "waiting" && state !== "done"} role="status">
								{state === "waiting" ? (connection.typing ? "Waiting" : "Waits for Type") : state === "done" ? "Uploaded" : TEXTS[state]}
							</span>
						{/if}
					</div>
					{#if state !== "waiting" && state !== "sending" && state !== "done"}
						<Button variant="ghost" ariaLabel="Try {name} again" onclick={() => uploads.retry(id)}>Try again</Button>
					{/if}
					<Button
						variant="ghost"
						ariaLabel={state === "waiting" || state === "sending" ? `Cancel ${name}` : `Remove ${name} from this list`}
						onclick={() => uploads.remove(id)}><Icon name="close" /></Button
					>
				</li>
			{/each}
		</ul>
	{/if}
</dialog>

<style>
	dialog {
		box-sizing: border-box;
		width: 100%;
		max-width: none;
		height: 100dvh;
		max-height: none;
		margin: 0;
		padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
		border: 0;
		background: var(--color-background);
		color: var(--color-text);
	}

	dialog[open] {
		display: flex;
		flex-direction: column;
	}

	/* design.md §7: touch targets of at least 44px. */
	dialog :global(.btn.btn) {
		min-width: calc(var(--space-1) * 11);
		height: calc(var(--space-1) * 11);
		flex: none;
	}

	header,
	.tools {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2);
	}

	.tools {
		border-bottom: var(--border-width-sm) solid var(--color-border);
	}

	.title {
		flex: 1;
		min-width: 0;
		padding-left: var(--space-2);
	}

	h1 {
		overflow: hidden;
		font-size: var(--text-lg);
		line-height: var(--leading-lg);
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	p {
		margin: 0;
	}

	.path {
		overflow-x: auto;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		line-height: var(--leading-xs);
		scrollbar-width: none;
		white-space: nowrap;
	}

	.message,
	.file {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-4);
	}

	.file {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}

	img {
		flex: 0 1 auto;
		min-height: 0;
		max-width: 100%;
		object-fit: contain;
		border-radius: var(--radius-md);
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.entries {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.entries button {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: calc(var(--space-1) * 13);
		padding: var(--space-2) var(--space-4);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
	}

	.entries button:active {
		background: var(--liquid-press);
	}

	.entries button:focus-visible {
		outline: var(--border-width-md) solid var(--color-text);
		outline-offset: calc(var(--border-width-md) * -2);
	}

	.name {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.about,
	.empty,
	.tools span,
	.upload span[role="status"] {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		line-height: var(--leading-xs);
	}

	.empty {
		padding: var(--space-4);
	}

	.failed,
	.upload .failed.failed {
		color: var(--color-text);
		font-weight: var(--weight-semibold);
	}

	.uploads {
		flex: none;
		max-height: 40%;
		overflow-y: auto;
		border-top: var(--border-width-sm) solid var(--color-border-strong);
		background: var(--color-surface);
	}

	.uploads li {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-2) var(--space-1) var(--space-4);
	}

	.upload {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		font-size: var(--text-sm);
		line-height: var(--leading-sm);
	}

	progress {
		width: 100%;
		height: var(--space-2);
		appearance: none;
		border: 0;
		border-radius: var(--radius-full);
		background: var(--color-border-strong);
		overflow: hidden;
	}

	/* The browser's own makes the part not yet sent white. */
	progress::-webkit-progress-bar {
		background: transparent;
	}

	progress::-webkit-progress-value {
		background: var(--color-primary);
	}

	progress::-moz-progress-bar {
		background: var(--color-primary);
	}
</style>
