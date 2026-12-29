<script lang="ts">
	// FR-24 / components.md — the Settings panel's "Remote access" group.
	import { onDestroy } from "svelte";
	import Button from "$lib/components/Button.svelte";
	import SegmentedControl from "$lib/components/SegmentedControl.svelte";
	import { remoteStore } from "$lib/stores/remote.svelte";
	import {
		errorMessage,
		remoteCancelPairing,
		remoteOfferPairing,
		remoteRemoveDevice,
		remoteStart,
		remoteStop,
		type PairingOfferDto,
	} from "$lib/api";

	const status = $derived(remoteStore.status);
	let busy = $state(false);
	let error = $state("");
	let offer = $state<PairingOfferDto | null>(null);
	let expiry: ReturnType<typeof setTimeout> | undefined;

	async function run(action: () => Promise<unknown>) {
		busy = true;
		error = "";
		try {
			await action();
			await remoteStore.refresh();
		} catch (e) {
			error = errorMessage(e);
		} finally {
			busy = false;
		}
	}

	function hideOffer() {
		clearTimeout(expiry);
		offer = null;
	}

	const showOffer = () =>
		run(async () => {
			hideOffer();
			offer = await remoteOfferPairing();
			expiry = setTimeout(hideOffer, offer.seconds * 1000);
		});

	const cancelOffer = () => {
		hideOffer();
		return run(remoteCancelPairing);
	};

	// The code works once: it is used up as soon as a phone asks.
	$effect(() => {
		if (status.request || !status.enabled) hideOffer();
	});

	onDestroy(() => {
		clearTimeout(expiry);
		if (offer) remoteCancelPairing().catch(() => {});
	});
</script>

<section>
	<h3>Remote access</h3>
	<p class="hint">
		See and use your terminals on your phone, at home or away. Needs Tailscale on this computer and on the phone.
		Always starts switched off.
	</p>
	<SegmentedControl
		options={[
			{ value: "off", label: "Off" },
			{ value: "on", label: busy && !status.enabled ? "Starting…" : "On" },
		]}
		value={status.enabled ? "on" : "off"}
		onChange={(value) => {
			if (!busy && (value === "on") !== status.enabled) run(value === "on" ? remoteStart : remoteStop);
		}}
		ariaLabel="Remote access"
	/>
	{#if error || status.problem}<p class="error" role="alert">{error || status.problem}</p>{/if}

	{#if status.enabled}
		{#if offer}
			<div class="offer">
				<svg class="qr" viewBox="0 0 {offer.size} {offer.size}" role="img" aria-label="QR code to connect a phone" shape-rendering="crispEdges">
					<path d={offer.path} />
				</svg>
				<div class="offer-text">
					<p class="hint">Scan this with the phone's camera, then allow the phone here. The code works once, for 2 minutes.</p>
					<Button variant="secondary" size="sm" onclick={cancelOffer}>Cancel</Button>
				</div>
			</div>
		{:else}
			<Button variant="secondary" size="sm" onclick={showOffer} disabled={busy}>Connect a phone</Button>
		{/if}
		{#if status.refused > 0}
			<p class="warning" role="status">
				{status.refused === 1 ? "1 attempt" : `${status.refused} attempts`} to connect with a wrong or expired code refused.
			</p>
		{/if}
	{/if}

	{#if status.devices.length > 0}
		<ul class="devices" aria-label="Connected phones">
			{#each status.devices as device (device.id)}
				<li>
					<span class="device">
						<span class="device-name">{device.name}</span>
						<span class="hint">
							{device.connected ? "Connected now" : `Added ${new Date(device.pairedAt).toLocaleDateString()}`}
						</span>
					</span>
					<Button
						variant="ghost"
						size="sm"
						ariaLabel={`Remove ${device.name}`}
						onclick={() => run(() => remoteRemoveDevice(device.id))}>Remove</Button
					>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	section {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-3);
	}

	h3,
	p {
		margin: 0;
	}

	.hint,
	.error,
	.warning {
		font-size: var(--text-xs);
		line-height: var(--leading-xs);
	}

	.hint {
		color: var(--color-text-muted);
	}

	.error {
		color: var(--color-danger);
		overflow-wrap: anywhere;
	}

	.warning {
		color: var(--color-warning);
	}

	.offer {
		display: flex;
		align-items: center;
		gap: var(--space-4);
	}

	.qr {
		flex-shrink: 0;
		width: calc(var(--space-16) * 3);
		border-radius: var(--radius-md);
		background: var(--color-qr-background);
		fill: var(--color-qr-code);
	}

	.offer-text {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-3);
	}

	.devices {
		align-self: stretch;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.devices li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-2) 0;
		border-top: var(--border-width-sm) solid var(--color-border);
	}

	.device {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.device-name {
		overflow-wrap: anywhere;
	}
</style>
