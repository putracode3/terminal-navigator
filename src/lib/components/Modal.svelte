<script lang="ts">
	import type { Snippet } from "svelte";

	let {
		open,
		title,
		variant = "form",
		closeOnBackdropClick = true,
		onClose,
		children,
		footer,
	}: {
		open: boolean;
		title: string;
		/** `settings`: always the same height; the content lays out and scrolls
		 *  its own columns. */
		variant?: "form" | "confirm" | "settings";
		closeOnBackdropClick?: boolean;
		onClose: () => void;
		children: Snippet;
		footer: Snippet;
	} = $props();

	let dialogEl: HTMLDivElement | undefined = $state();
	let previouslyFocused: HTMLElement | null = null;

	$effect(() => {
		if (open) {
			previouslyFocused = document.activeElement as HTMLElement;
			queueMicrotask(() => {
				dialogEl?.querySelector<HTMLElement>("button, input, textarea, [tabindex]")?.focus();
			});
		} else {
			previouslyFocused?.focus();
		}
	});

	function focusableEls(): HTMLElement[] {
		if (!dialogEl) return [];
		return Array.from(
			dialogEl.querySelectorAll<HTMLElement>('button, input, textarea, [tabindex]:not([tabindex="-1"])'),
		);
	}

	// Pressing the mouse beside the dialog would move the focus out of it, and
	// Escape and Tab would no longer reach it.
	function keepFocusInside(e: MouseEvent) {
		if (e.target === e.currentTarget) e.preventDefault();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === "Escape") {
			e.stopPropagation();
			onClose();
			return;
		}
		if (e.key === "Tab") {
			const els = focusableEls();
			if (els.length === 0) return;
			const first = els[0];
			const last = els[els.length - 1];
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
	}
</script>

{#if open}
	<div
		class="backdrop"
		onclick={() => closeOnBackdropClick && onClose()}
		onmousedown={keepFocusInside}
		role="presentation"
	>
		<div
			class="dialog dialog-{variant}"
			role="dialog"
			aria-modal="true"
			aria-labelledby="modal-title"
			tabindex="-1"
			bind:this={dialogEl}
			onclick={(e) => e.stopPropagation()}
			onkeydown={handleKeydown}
		>
			<header class="dialog-header">
				<h2 id="modal-title">{title}</h2>
				<button class="close-btn" aria-label="Close dialog" onclick={() => onClose()}>✕</button>
			</header>
			<div class="dialog-body">
				{@render children()}
			</div>
			<footer class="dialog-footer">
				{@render footer()}
			</footer>
		</div>
	</div>
{/if}

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		background: var(--color-backdrop);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: var(--z-modal-backdrop);
		animation: backdrop-in var(--duration-base) var(--ease-out);
	}

	.dialog {
		background: var(--color-surface-elevated);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-lg);
		z-index: var(--z-modal);
		display: flex;
		flex-direction: column;
		max-height: 80vh;
		animation: dialog-in var(--duration-base) var(--ease-out);
	}

	/* FR-14 glass state (components.md, Modal). Gated on [data-glass="on"]
	   rather than relying on --glass-intensity being 0, so that at zero the
	   backdrop-filter property is absent entirely instead of computing to
	   blur(0px) — which would still pay the compositing cost (NFR-9,
	   design.md §4.6). The alpha floor lives in the token, not here. */
	:global(:root[data-glass="on"]) .dialog {
		background: var(--color-surface-elevated-glass);
		backdrop-filter: blur(var(--glass-blur));
		border-top: var(--border-width-sm) solid var(--glass-edge);
	}

	.dialog-form {
		width: var(--modal-width-form);
	}

	.dialog-confirm {
		width: var(--modal-width-confirm);
	}

	.dialog-settings {
		width: min(var(--modal-width-settings), 100vw - var(--space-8));
		height: var(--modal-height-settings);
	}

	.dialog-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-4) var(--space-6);
		border-bottom: var(--border-width-sm) solid var(--color-border);
	}

	.close-btn {
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		cursor: pointer;
		font-size: var(--text-sm);
		padding: var(--space-1);
		border-radius: var(--radius-sm);
	}
	.close-btn:hover {
		background: var(--color-surface);
		color: var(--color-text);
	}

	.dialog-body {
		padding: var(--space-6);
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
	}

	.dialog-settings .dialog-body {
		flex: 1;
		flex-direction: row;
		gap: 0;
		min-height: 0;
		padding: 0;
		overflow: hidden;
	}

	@media (max-width: 720px) { /* token-exempt: media queries cannot use var() */
		.dialog-settings .dialog-body {
			flex-direction: column;
		}
	}

	.dialog-footer {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
		padding: var(--space-4) var(--space-6);
		border-top: var(--border-width-sm) solid var(--color-border);
	}

	@keyframes backdrop-in {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	@keyframes dialog-in {
		from {
			opacity: 0;
			transform: scale(0.98);
		}
		to {
			opacity: 1;
			transform: scale(1);
		}
	}
</style>
