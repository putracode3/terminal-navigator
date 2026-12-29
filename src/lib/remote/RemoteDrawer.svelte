<script lang="ts">
	// FR-29 — the sidebar on the phone: over the terminals while the phone is
	// upright, beside them while it lies on its side.
	import type { Snippet } from "svelte";
	import Button from "$lib/components/Button.svelte";
	import Icon from "./Icon.svelte";

	let { open = $bindable(), docked, children }: { open: boolean; docked: boolean; children: Snippet } = $props();

	let dialog: HTMLDialogElement;

	// A modal <dialog> brings the focus trap, Escape and Android's Back.
	$effect(() => {
		if (!open) return;
		if (docked) dialog.show();
		else dialog.showModal();
		return () => dialog.close();
	});
</script>

<!-- Turning the phone closes and opens it in one go; "close" arrives after,
     even when the drawer is gone by then. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
	bind:this={dialog}
	class="liquid"
	class:docked
	aria-label="Terminals"
	onclose={() => !dialog?.open && (open = false)}
	onclick={(e) => e.target === dialog && (open = false)}
>
	<div class="content">
		<header>
			<h1>Terminals</h1>
			<Button variant="ghost" ariaLabel="Close the list" onclick={() => (open = false)}><Icon name="close" /></Button>
		</header>
		{@render children()}
	</div>
</dialog>

<style>
	dialog {
		width: min(var(--sidebar-width-max), 84vw);
		max-width: none;
		height: calc(100dvh - var(--space-2) * 2);
		max-height: none;
		margin: var(--space-2);
		padding: 0;
		border: 0;
		overflow: hidden;
	}

	dialog[open] {
		animation: slide var(--duration-slow) var(--ease-out);
	}

	dialog::backdrop {
		background: var(--color-backdrop);
	}

	.docked {
		position: static;
		flex: none;
		width: var(--sidebar-width);
		margin: var(--space-2) 0 var(--space-2) calc(var(--space-2) + env(safe-area-inset-left));
	}

	@keyframes slide {
		from {
			opacity: 0;
			transform: translateX(calc(var(--space-16) * -1));
		}
	}

	@media (prefers-reduced-motion: reduce) {
		dialog[open] {
			animation: none;
		}
	}

	.content {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		box-sizing: border-box;
		height: 100%;
		padding: var(--space-2) 0 calc(var(--space-4) + env(safe-area-inset-bottom));
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 var(--space-2) 0 var(--space-4);
	}

	h1 {
		font-size: var(--text-xl);
		line-height: var(--leading-xl);
	}
</style>
