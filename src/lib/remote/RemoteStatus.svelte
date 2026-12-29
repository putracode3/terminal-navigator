<script lang="ts">
	// FR-28 on the phone: a word, and a dot that has the colour, because on
	// glass only --color-text is legible everywhere (design.md §4.8).
	import type { ProgramState } from "$lib/program-status";

	let { status }: { status: ProgramState | undefined } = $props();

	/** Working needs a word here: nothing else says it. */
	const WORDS = { blocked: "needs you", error: "failed", done: "done", working: "working", idle: "" };
</script>

{#if status && WORDS[status]}<span class="status {status}">{WORDS[status]}</span>{/if}

<style>
	.status {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex: none;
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
</style>
