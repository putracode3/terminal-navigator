<script lang="ts">
	// components.md "Program status" (v3.37, FR-28). Words, not colour alone.
	import { statusText, type StatusRecord } from "$lib/program-status";

	let { status }: { status: StatusRecord } = $props();

	const detail = $derived([status.app, status.msg ?? status.title].filter(Boolean).join(": "));
</script>

{#if status.state !== "idle"}
	<span class="mark {status.state}" title={detail || undefined}>
		{#if status.state === "working"}<span class="dot" aria-hidden="true"></span>{/if}{statusText(status)}
	</span>
{/if}

<style>
	.mark {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		flex-shrink: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.blocked,
	.done,
	.error {
		font-weight: var(--weight-semibold);
	}

	.blocked {
		color: var(--color-warning);
	}

	.done {
		color: var(--color-text);
	}

	.error {
		color: var(--color-danger);
	}

	.dot {
		width: var(--space-1);
		height: var(--space-1);
		border-radius: var(--radius-full);
		background: var(--color-primary);
	}
</style>
