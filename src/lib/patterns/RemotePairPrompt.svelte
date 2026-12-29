<script lang="ts">
	// FR-24 — asks about a phone that wants to connect, wherever in the app the
	// user is. Closing it in any way means no.
	import Button from "$lib/components/Button.svelte";
	import Modal from "$lib/components/Modal.svelte";
	import { errorMessage, remoteAnswerPairing } from "$lib/api";
	import { remoteStore } from "$lib/stores/remote.svelte";

	const request = $derived(remoteStore.status.request);
	let error = $state("");

	async function answer(accept: boolean) {
		if (!request) return;
		error = "";
		try {
			await remoteAnswerPairing(request.id, accept);
		} catch (e) {
			error = errorMessage(e);
		}
		await remoteStore.refresh().catch((e) => console.error("remote access:", errorMessage(e)));
	}
</script>

<Modal
	open={!!request || !!error}
	title={error ? "Phone not connected" : "Allow this phone?"}
	variant="confirm"
	closeOnBackdropClick={false}
	onClose={() => (error ? (error = "") : answer(false))}
>
	{#snippet children()}
		{#if error}
			<p>{error}</p>
		{:else if request}
			<p><strong>{request.name}</strong> wants to see your terminals and type into them.</p>
			<p>Only allow it if you have just scanned the code yourself. It stays allowed until you remove it in Settings.</p>
		{/if}
	{/snippet}
	{#snippet footer()}
		{#if error}
			<Button variant="secondary" onclick={() => (error = "")}>Close</Button>
		{:else}
			<Button variant="secondary" onclick={() => answer(false)}>Don't allow</Button>
			<Button variant="primary" onclick={() => answer(true)}>Allow</Button>
		{/if}
	{/snippet}
</Modal>
