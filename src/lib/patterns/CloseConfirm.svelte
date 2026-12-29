<script lang="ts">
	// FR-27 / components.md "Close confirmation". Any way of dismissing it
	// means no.
	import Button from "$lib/components/Button.svelte";
	import Modal from "$lib/components/Modal.svelte";
	import { errorMessage } from "$lib/api";
	import { closeGuard } from "$lib/stores/close-guard.svelte";

	const question = $derived(closeGuard.question);
	const app = $derived(question?.what === "app");

	function answer(close: boolean) {
		closeGuard.answer(close).catch((err) => console.error("closing failed:", errorMessage(err)));
	}
</script>

<Modal
	open={!!question}
	title={app ? "Close Terminal Navigator?" : "Close this terminal?"}
	variant="confirm"
	closeOnBackdropClick={false}
	onClose={() => answer(false)}
>
	{#snippet children()}
		{#if question}
			{@const names = [...new Set(question.programs)].join(", ")}
			{#if question.programs.length === 1}
				<p><strong>{names}</strong> is still running and will be stopped.</p>
			{:else}
				<p>{question.programs.length} programs are still running: <strong>{names}</strong>. They will be stopped.</p>
			{/if}
		{/if}
	{/snippet}
	{#snippet footer()}
		<Button variant="secondary" onclick={() => answer(false)}>Cancel</Button>
		<Button variant="danger" onclick={() => answer(true)}>{app ? "Close app" : "Close terminal"}</Button>
	{/snippet}
</Modal>
