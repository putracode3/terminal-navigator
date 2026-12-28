<script lang="ts">
	// components.md → Find Bar (v3.26, FR-20). Presentational: TerminalPane
	// owns the search itself and passes the result down.
	import { tooltip } from "$lib/tooltip";
	import { matchesCombo } from "$lib/keybindings";
	import { settingsStore } from "$lib/stores/settings.svelte";
	import { formatFindCount, type FindResult } from "$lib/terminal-find";

	let {
		query,
		caseSensitive,
		result,
		onQuery,
		onToggleCase,
		onPrevious,
		onNext,
		onClose,
		onFocus,
	}: {
		query: string;
		caseSensitive: boolean;
		result: FindResult | null;
		onQuery: (query: string) => void;
		onToggleCase: () => void;
		/** Towards older output (up). */
		onPrevious: () => void;
		/** Towards newer output (down). */
		onNext: () => void;
		onClose: () => void;
		/** Focus entered the bar: its pane becomes the focused one, so pane
		 *  shortcuts act on the pane being searched. */
		onFocus: () => void;
	} = $props();

	let rootEl: HTMLDivElement | undefined = $state();
	let inputEl: HTMLInputElement | undefined = $state();

	export function focusField() {
		inputEl?.focus();
		inputEl?.select();
	}

	export function hasFocus(): boolean {
		return !!rootEl?.contains(document.activeElement);
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === "Escape") {
			e.preventDefault();
			onClose();
		} else if (matchesCombo(e, settingsStore.keybindings["terminal.find"])) {
			e.preventDefault();
			focusField();
		} else if (e.key === "Enter" && e.target === inputEl) {
			e.preventDefault();
			if (e.shiftKey) onNext();
			else onPrevious();
		}
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- a landmark around real controls; the handlers only catch Escape, the find shortcut and focus moving in -->
<div class="find-bar" role="search" bind:this={rootEl} onkeydown={handleKeydown} onfocusin={onFocus}>
	<input
		type="text"
		aria-label="Find in terminal"
		placeholder="Find…"
		autocomplete="off"
		spellcheck="false"
		value={query}
		bind:this={inputEl}
		oninput={(e) => onQuery(e.currentTarget.value)}
	/>
	<span class="count" role="status">{query && result ? formatFindCount(result) : ""}</span>
	<button
		type="button"
		class="toggle"
		aria-label="Match case"
		aria-pressed={caseSensitive}
		use:tooltip={"Match case"}
		onclick={onToggleCase}>Aa</button
	>
	<button
		type="button"
		aria-label="Previous match"
		disabled={!query}
		use:tooltip={"Previous match (Enter)"}
		onclick={onPrevious}
	>
		<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 15l6 -6l6 6" /></svg>
	</button>
	<button
		type="button"
		aria-label="Next match"
		disabled={!query}
		use:tooltip={"Next match (Shift+Enter)"}
		onclick={onNext}
	>
		<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 9l6 6l6 -6" /></svg>
	</button>
	<button type="button" aria-label="Close find" use:tooltip={"Close (Escape)"} onclick={onClose}>
		<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6l-12 12" /></svg>
	</button>
</div>

<style>
	/* Floats over the terminal instead of taking a row from it: a row would
	   resize the PTY and make every full-screen program redraw. */
	.find-bar {
		position: absolute;
		top: var(--space-2);
		right: var(--space-2);
		max-width: calc(100% - 2 * var(--space-2));
		z-index: var(--z-sticky);
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1);
		background: var(--color-surface-elevated);
		border: var(--border-width-sm) solid var(--color-border-strong);
		border-radius: var(--radius-md);
		box-shadow: var(--shadow-md);
	}

	input {
		/* token-exempt: preferred field width; shrinks first in a narrow pane */
		flex: 0 1 12rem;
		min-width: 0;
		height: var(--control-height-sm);
		padding: 0 var(--space-2);
		background: var(--color-surface);
		border: var(--border-width-sm) solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text);
		font-size: var(--text-xs);
		outline: none;
	}
	input:focus {
		border-color: var(--color-primary);
	}

	.count {
		flex-shrink: 0;
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
		white-space: nowrap;
	}
	.count:not(:empty) {
		padding: 0 var(--space-1);
	}

	button {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: var(--control-height-sm);
		height: var(--control-height-sm);
		padding: 0;
		background: transparent;
		border: none;
		border-radius: var(--radius-sm);
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		cursor: pointer;
	}
	button:hover:not(:disabled) {
		background: var(--color-surface);
		color: var(--color-text);
	}
	button:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	button:focus-visible {
		outline: var(--border-width-md) solid var(--color-focus);
		outline-offset: calc(-1 * var(--border-width-md));
	}
	/* Same pressed look as the Title Bar's Active-terminals toggle. */
	.toggle[aria-pressed="true"] {
		background: var(--color-primary-bg-subtle);
		color: var(--color-text);
		box-shadow: inset 0 calc(-1 * var(--border-width-md)) 0 var(--color-primary);
	}
</style>
