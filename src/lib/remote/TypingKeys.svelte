<script lang="ts">
	// FR-24 — brings up the phone's keyboard and adds the keys it lacks.
	// Upright, every letter goes to the terminal at once. With `compose`, for a
	// phone on its side, it is written in a field that shows it, and sent whole.
	import { untrack } from "svelte";
	import Button from "$lib/components/Button.svelte";
	import Icon, { type IconName } from "./Icon.svelte";
	import { BACKSPACE, EMPTY, TypedText, controlCode, keyCode, pasted } from "./typed-text";

	let { send, modes, compose = false, target = "", draft = $bindable("") }: {
		send: (data: string) => void;
		/** Of the program in the terminal, now. */
		modes: () => { bracketedPasteMode: boolean; applicationCursorKeysMode: boolean };
		compose?: boolean;
		/** Where it goes, for the empty field. */
		target?: string;
		/** Written, but not sent. */
		draft?: string;
	} = $props();

	const KEYS: { key: string; name: string; icon?: IconName }[] = [
		{ key: "Escape", name: "Esc" },
		{ key: "Tab", name: "Tab" },
		{ key: "ArrowLeft", name: "Left", icon: "left" },
		{ key: "ArrowDown", name: "Down", icon: "down" },
		{ key: "ArrowUp", name: "Up", icon: "up" },
		{ key: "ArrowRight", name: "Right", icon: "right" },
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

	$effect(() => {
		field.value = compose ? EMPTY + untrack(() => draft) : EMPTY;
		typed.reset();
	});

	function write(text: string) {
		draft = text;
		field.value = EMPTY + text;
	}

	/** Puts what is written into the terminal, without Enter. */
	function flush() {
		if (draft) send(draft.includes("\n") ? pasted(draft, modes().bracketedPasteMode) : draft);
		write("");
	}

	function submit() {
		flush();
		send("\r");
	}

	function onCompose(e: Event) {
		const { value } = field;
		const written = value.startsWith(EMPTY) ? value.slice(EMPTY.length) : value;
		const added = [...written].length - [...draft].length;
		if (ctrl && added === 1) {
			const at = field.selectionStart;
			ctrl = false;
			send(controlCode([...value.slice(0, at)].pop() ?? ""));
			write(draft);
		} else if (/^insert(LineBreak|Paragraph)$/.test((e as InputEvent).inputType)) {
			submit();
		} else if (value === "" && !draft) {
			// Phones report Backspace only when there is something to delete.
			write("");
			send(BACKSPACE);
		} else {
			draft = written;
			if (!value.startsWith(EMPTY)) write(written);
		}
	}

	/** What is typed next no longer continues what is in the field. */
	export function clear() {
		if (compose) return;
		field.value = EMPTY;
		typed.reset();
	}

	function onInput(e: Event) {
		if (compose) return onCompose(e);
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
		// Esc interrupts; what is written is for afterwards.
		if (compose && key !== "Escape") flush();
		send(code);
		return true;
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.isComposing || e.altKey || e.metaKey) return;
		if (compose && e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			submit();
		} else if (press(e.key, e.ctrlKey || ctrl)) {
			e.preventDefault();
		} else if (e.ctrlKey && e.key.length === 1 && e.key.toLowerCase() !== "v") {
			// Ctrl+V stays the browser's, for pasting.
			e.preventDefault();
			clear();
			send(controlCode(e.key));
		}
	}

	/** As one block; with `compose` it can still be changed before it is sent. */
	export function paste(text: string) {
		if (compose) return write(draft + text);
		clear();
		send(pasted(text, modes().bracketedPasteMode));
	}

	function onPaste(e: ClipboardEvent) {
		if (compose) return;
		e.preventDefault();
		const text = e.clipboardData?.getData("text/plain");
		if (text) paste(text);
	}
</script>

<!-- The default action of mousedown would take the focus from the field, and
     the phone would close its keyboard. -->
<div
	class="keys liquid"
	class:compose
	role="toolbar"
	aria-label="Keys"
	tabindex="-1"
	onmousedown={(e) => !(compose && e.target === field) && e.preventDefault()}
>
	<div class="entry">
		<textarea
			bind:this={field}
			value={EMPTY}
			aria-label="Type into the terminal"
			autocomplete="off"
			autocapitalize="none"
			spellcheck="false"
			enterkeyhint={compose ? "send" : "enter"}
			rows="1"
			oninput={onInput}
			onkeydown={onKeydown}
			onpaste={onPaste}
		></textarea>
		{#if compose && !draft}<span class="hint" aria-hidden="true">Type for {target}</span>{/if}
	</div>
	<Button variant="ghost" ariaPressed={ctrl} onclick={() => (ctrl = !ctrl)}>Ctrl</Button>
	{#each KEYS as { key, name, icon } (key)}
		<Button variant="ghost" ariaLabel={name} onclick={() => press(key, ctrl)}>{#if icon}<Icon name={icon} />{:else}{name}{/if}</Button>
	{/each}
	{#if compose}<Button onclick={submit}>Send</Button>{/if}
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

	.compose {
		bottom: calc(var(--space-1) + env(safe-area-inset-bottom));
	}

	.compose .entry {
		position: relative;
		flex: 1;
		min-width: 0;
		margin-right: var(--space-1);
	}

	/* Solid: glass on glass is not allowed, and text needs a quiet ground. */
	.compose textarea {
		position: static;
		display: block;
		box-sizing: border-box;
		width: 100%;
		height: calc(var(--space-1) * 11);
		padding: calc(var(--space-1) * 2.5) var(--space-3);
		border: var(--border-width-sm) solid var(--color-border-strong);
		border-radius: var(--liquid-radius);
		background: var(--color-background);
		color: var(--color-text);
		font-family: var(--font-family-mono);
		font-size: var(--text-base);
		line-height: var(--leading-base);
		white-space: pre;
		overflow: auto hidden;
		scrollbar-width: none;
		opacity: 1;
		pointer-events: auto;
	}

	.compose textarea:focus-visible {
		outline: none;
		border-color: var(--color-text);
	}

	.hint {
		position: absolute;
		inset: 0 var(--space-3) 0 var(--space-6);
		overflow: hidden;
		color: var(--color-text-muted);
		line-height: calc(var(--space-1) * 11);
		text-overflow: ellipsis;
		white-space: nowrap;
		pointer-events: none;
	}
</style>
