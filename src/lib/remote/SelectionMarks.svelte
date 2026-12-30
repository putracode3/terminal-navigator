<script lang="ts" module>
	import type { Point } from "./selection";

	/** Where things are in the terminal's box; an end out of sight is `null`. */
	export interface Marks {
		start: Point | null;
		end: Point | null;
		/** Width of the box: a handle that would hang over its side is turned. */
		width: number;
		/** Something is chosen; otherwise only pasting is offered. */
		text: boolean;
		/** Top of the bar. */
		bar: number;
	}
</script>

<script lang="ts">
	// FR-31 — the two ends of the chosen text, to drag, and what to do with it.
	import Button from "$lib/components/Button.svelte";

	let { marks, note, canPaste, onGrab, onDrag, onDrop, onCopy, onPaste }: {
		marks: Marks;
		/** Instead of the buttons: what became of it. */
		note: string | null;
		canPaste: boolean;
		onGrab: (which: "start" | "end", at: Point) => void;
		onDrag: (to: Point) => void;
		onDrop: () => void;
		onCopy: () => void;
		onPaste: () => void;
	} = $props();

	/** Width of the drop. */
	const DROP = 20;

	function grab(e: PointerEvent, which: "start" | "end") {
		(e.currentTarget as Element).setPointerCapture(e.pointerId);
		onGrab(which, { x: e.clientX, y: e.clientY });
	}
</script>

{#each ["start", "end"] as const as which (which)}
	{@const at = marks[which]}
	{#if marks.text}
		<!-- Stays in the page while out of sight: a finger may be holding it. -->
		<div
			class="handle {which}"
			class:left={at && (which === "start" ? at.x >= DROP : at.x > marks.width - DROP)}
			class:away={!at}
			aria-hidden="true"
			style:left="{at?.x ?? 0}px"
			style:top="{at?.y ?? 0}px"
			onpointerdown={(e) => grab(e, which)}
			onpointermove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && onDrag({ x: e.clientX, y: e.clientY })}
			onlostpointercapture={onDrop}
			onmousedown={(e) => e.preventDefault()}
		></div>
	{/if}
{/each}

<!-- Keeps the focus, and with it the phone's keyboard, where it is. -->
<div class="liquid bar" role="toolbar" aria-label="Chosen text" tabindex="-1" style:top="{marks.bar}px" onmousedown={(e) => e.preventDefault()}>
	{#if note}
		<p role="status">{note}</p>
	{:else}
		{#if marks.text}<Button variant="ghost" onclick={onCopy}>Copy</Button>{/if}
		{#if canPaste}<Button variant="ghost" onclick={onPaste}>Paste</Button>{/if}
	{/if}
</div>

<style>
	/* 44px to touch, the drop itself is smaller. */
	.handle {
		position: absolute;
		z-index: 1;
		width: calc(var(--space-1) * 11);
		height: calc(var(--space-1) * 11);
		touch-action: none;
	}

	.handle::before {
		content: "";
		position: absolute;
		top: 0;
		width: var(--space-5);
		height: var(--space-5);
		border: var(--border-width-md) solid var(--color-background);
		background: var(--color-text);
		box-sizing: border-box;
	}

	.handle::before {
		left: 0;
		border-radius: 0 var(--radius-full) var(--radius-full) var(--radius-full);
	}

	/* Hangs to the left of the end it moves. */
	.left {
		transform: translateX(-100%);
	}

	.left::before {
		right: 0;
		left: auto;
		border-radius: var(--radius-full) 0 var(--radius-full) var(--radius-full);
	}

	.away {
		visibility: hidden;
	}

	.bar {
		position: absolute;
		z-index: 2;
		left: 50%;
		display: flex;
		align-items: center;
		box-sizing: border-box;
		min-height: calc(var(--space-1) * 13);
		max-width: calc(100% - var(--space-4));
		padding: var(--space-1);
		transform: translateX(-50%);
	}

	.bar :global(.btn) {
		padding: 0 var(--space-4);
	}

	p {
		margin: 0;
		padding: 0 var(--space-3);
		font-size: var(--text-sm);
		line-height: var(--leading-sm);
	}
</style>
