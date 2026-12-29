<script lang="ts">
	// FR-24 — brings up the phone's keyboard and adds the keys it lacks.
	import Button from "$lib/components/Button.svelte";
	import { EMPTY, TypedText, controlCode, keyCode, pasted } from "./typed-text";

	let { send, modes }: {
		send: (data: string) => void;
		/** Of the program in the terminal, now. */
		modes: () => { bracketedPasteMode: boolean; applicationCursorKeysMode: boolean };
	} = $props();

	const KEYS = [
		{ key: "Escape", name: "Esc", label: "Esc" },
		{ key: "Tab", name: "Tab", label: "Tab" },
		{ key: "ArrowLeft", name: "Left", label: "←" },
		{ key: "ArrowDown", name: "Down", label: "↓" },
		{ key: "ArrowUp", name: "Up", label: "↑" },
		{ key: "ArrowRight", name: "Right", label: "→" },
	];

	let field: HTMLTextAreaElement;
	/** For the next key only. */
	let ctrl = $state(false);
	const typed = new TypedText();

	/** Must run inside a tap: phones open their keyboard only then. */
	export function focus() {
		field.focus({ preventScroll: true });
		field.setSelectionRange(field.value.length, field.value.length);
	}

	/** What is typed next no longer continues what is in the field. */
	export function clear() {
		field.value = EMPTY;
		typed.reset();
	}

	function onInput() {
		const data = typed.change(field.value);
		if (ctrl && [...data].length === 1) {
			ctrl = false;
			clear();
			send(controlCode(data));
			return;
		}
		if (typed.done) clear();
		if (data) send(data);
	}

	function press(key: string, withCtrl: boolean): boolean {
		const code = keyCode(key, withCtrl, modes().applicationCursorKeysMode);
		if (code === null) return false;
		ctrl = false;
		clear();
		send(code);
		return true;
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.isComposing || e.altKey || e.metaKey) return;
		if (press(e.key, e.ctrlKey || ctrl)) {
			e.preventDefault();
		} else if (e.ctrlKey && e.key.length === 1 && e.key.toLowerCase() !== "v") {
			// Ctrl+V stays the browser's, for pasting.
			e.preventDefault();
			clear();
			send(controlCode(e.key));
		}
	}

	function onPaste(e: ClipboardEvent) {
		e.preventDefault();
		clear();
		const text = e.clipboardData?.getData("text/plain");
		if (text) send(pasted(text, modes().bracketedPasteMode));
	}
</script>

<!-- The default action of mousedown would take the focus from the field, and
     the phone would close its keyboard. -->
<div class="keys liquid" role="toolbar" aria-label="Keys" tabindex="-1" onmousedown={(e) => e.preventDefault()}>
	<textarea
		bind:this={field}
		value={EMPTY}
		aria-label="Type into the terminal"
		autocomplete="off"
		autocapitalize="none"
		spellcheck="false"
		rows="1"
		oninput={onInput}
		onkeydown={onKeydown}
		onpaste={onPaste}
	></textarea>
	<Button variant="ghost" ariaPressed={ctrl} onclick={() => (ctrl = !ctrl)}>Ctrl</Button>
	{#each KEYS as { key, name, label } (key)}
		<Button variant="ghost" ariaLabel={name} onclick={() => press(key, ctrl)}>{label}</Button>
	{/each}
</div>

<style>
	.keys {
		position: absolute;
		inset: auto var(--space-2) calc(var(--space-2) + env(safe-area-inset-bottom));
		z-index: var(--z-sticky);
		display: flex;
		justify-content: space-between;
		padding: var(--space-1);
		animation: rise var(--duration-slow) var(--liquid-ease);
	}

	@keyframes rise {
		from {
			opacity: 0;
			transform: translateY(var(--space-6)) scale(0.94);
		}
	}

	.keys :global(.btn) {
		padding: 0 var(--space-1);
	}

	.keys :global(.btn[aria-pressed="true"]) {
		background: var(--color-warning);
		color: var(--color-background);
	}

	/* What is typed shows up in the terminal, not here. */
	textarea {
		position: absolute;
		inset: 0 auto auto 0;
		width: var(--border-width-sm);
		height: var(--border-width-sm);
		padding: 0;
		border: 0;
		opacity: 0;
		pointer-events: none;
		resize: none;
	}
</style>
