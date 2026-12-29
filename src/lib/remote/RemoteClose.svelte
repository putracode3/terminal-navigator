<script lang="ts">
	// FR-29 — asks before a pane or a session is closed from the phone. The computer does not
	// ask again: nobody may be there to answer.
	import { onMount } from "svelte";
	import Button from "$lib/components/Button.svelte";

	let { label, text = "Anything still running in it stops.", action = "Close pane", onAnswer }: {
		label: string;
		text?: string;
		action?: string;
		onAnswer: (close: boolean) => void;
	} = $props();

	let dialog: HTMLDialogElement;
	// Escape and Android's Back close it, which means no.
	onMount(() => dialog.showModal());

	function answer(close: boolean) {
		// Gives the focus back to what had it, and with it the keyboard.
		dialog.close();
		onAnswer(close);
	}
</script>

<dialog bind:this={dialog} class="liquid" role="alertdialog" aria-labelledby="close-title" aria-describedby="close-text" oncancel={() => onAnswer(false)}>
	<h1 id="close-title">Close {label}?</h1>
	<p id="close-text">{text}</p>
	<div class="answers">
		<Button variant="ghost" onclick={() => answer(false)}>Keep open</Button>
		<Button onclick={() => answer(true)}>{action}</Button>
	</div>
</dialog>

<style>
	dialog {
		box-sizing: border-box;
		width: min(var(--sidebar-width-max), 84vw);
		padding: var(--space-6);
		border: 0;
		color: var(--color-text);
	}

	dialog::backdrop {
		background: var(--color-backdrop);
	}

	h1 {
		font-size: var(--text-xl);
		line-height: var(--leading-xl);
		overflow-wrap: anywhere;
	}

	p {
		margin: var(--space-2) 0 var(--space-6);
	}

	.answers {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}
</style>
