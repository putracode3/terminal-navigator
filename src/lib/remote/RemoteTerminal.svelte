<script lang="ts">
	// FR-24 — one of the computer's terminals on the phone. It keeps
	// the computer's grid size; the phone zooms and pans instead.
	import { flushSync, onMount } from "svelte";
	import { Terminal } from "@xterm/xterm";
	import "@xterm/xterm/css/xterm.css";
	import Button from "$lib/components/Button.svelte";
	import { getThemePreset } from "$lib/theme-presets";
	import type { RemoteConnection } from "./connection.svelte";
	import { TouchScroll, followTouch } from "./touch-scroll";
	import { reveal } from "./reveal";
	import TypingKeys from "./TypingKeys.svelte";

	let { connection, session, title, onBack }: {
		connection: RemoteConnection;
		session: string;
		title: string;
		onBack: () => void;
	} = $props();

	const MIN_FONT = 5;
	const MAX_FONT = 24;
	/** Smallest size "fit" picks by itself; wider grids are panned. */
	const MIN_FIT_FONT = 8;
	/** Smallest text when the computer's terminal takes the phone's shape. */
	const MIN_FITTED_FONT = 12;

	let scroller: HTMLDivElement;
	let holder: HTMLDivElement;
	let term = $state.raw<Terminal>();
	let keys = $state<TypingKeys>();
	let typedAt = -Infinity;
	/** After typing, the screen follows the cursor for this long. */
	const FOLLOW_MS = 1500;

	function toggleTyping() {
		connection.setTyping(!connection.typing);
		if (!connection.typing) return;
		// Now, not after the next frame: the keyboard opens only during a tap.
		flushSync();
		keys?.focus();
	}

	function send(data: string) {
		typedAt = performance.now();
		term?.scrollToBottom();
		connection.input(data);
	}

	/** Moves the box as little as needed to show the cursor. */
	function showCursor() {
		const screen = holder.querySelector<HTMLElement>(".xterm-screen");
		if (!term || !screen) return;
		const { cursorX, cursorY } = term.buffer.active;
		const [width, height] = [screen.offsetWidth / term.cols, screen.offsetHeight / term.rows];
		scroller.scrollTop = reveal(cursorY * height, height, scroller.scrollTop, scroller.clientHeight);
		scroller.scrollLeft = reveal(cursorX * width, width, scroller.scrollLeft, scroller.clientWidth, true);
	}

	$effect(() => {
		if (term) term.options.cursorInactiveStyle = connection.typing ? "block" : "outline";
	});

	function setFont(size: number) {
		if (!term) return;
		const line = term.buffer.active.viewportY;
		const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
		term.options.fontSize = Math.min(MAX_FONT, Math.max(MIN_FONT, size));
		// xterm.js 6 keeps its scroll position in pixels when the line height
		// changes, which jumps to other lines. No public call corrects both its
		// position and its limits.
		const viewport = (term as unknown as { _core?: { _viewport?: { _latestYDisp?: number; _sync?(line: number): void } } })
			._core?._viewport;
		if (viewport?._sync) {
			viewport._latestYDisp = undefined;
			viewport._sync(line);
		}
		if (atBottom) scroller.scrollTop = scroller.scrollHeight;
	}

	function zoom(delta: number) {
		setFont((term?.options.fontSize ?? MIN_FIT_FONT) + delta);
		if (connection.fitted) requestSize();
	}

	/** As many rows and columns as the screen has room for. */
	function requestSize() {
		const screen = holder.querySelector<HTMLElement>(".xterm-screen");
		if (!term || !screen?.offsetWidth) return;
		connection.fit({
			rows: Math.floor((scroller.clientHeight * term.rows) / screen.offsetHeight),
			cols: Math.floor((scroller.clientWidth * term.cols) / screen.offsetWidth),
		});
	}

	/** Without typing only the text changes; while typing the computer's
	 *  terminal takes the phone's shape, so nothing needs panning. */
	function onFit() {
		if (!connection.typing) return fit();
		if (connection.fitted) return connection.fit(null);
		setFont(Math.max(MIN_FITTED_FONT, term?.options.fontSize ?? 0));
		requestSize();
	}

	function fit() {
		const width = holder.querySelector<HTMLElement>(".xterm-screen")?.offsetWidth;
		if (!term || !width) return;
		const size = ((term.options.fontSize ?? MIN_FIT_FONT) * scroller.clientWidth) / width;
		setFont(Math.max(MIN_FIT_FONT, Math.floor(size * 2) / 2));
	}

	onMount(() => {
		const styles = getComputedStyle(document.documentElement);
		const t = new Terminal({
			disableStdin: true,
			cursorInactiveStyle: "outline",
			fontFamily: styles.getPropertyValue("--font-family-mono").trim(),
			fontSize: MIN_FIT_FONT,
			scrollback: 2000,
			theme: getThemePreset("app-default", "dark").theme,
		});
		term = t;
		t.open(holder);
		// Typing goes through TypingKeys (see typed-text.ts).
		if (t.textarea) t.textarea.disabled = true;
		const stopTouch = followTouch(
			scroller,
			new TouchScroll({
				lineHeight: () => (holder.querySelector<HTMLElement>(".xterm-screen")?.offsetHeight ?? 0) / t.rows || 1,
				scrollLines(lines) {
					const before = t.buffer.active.viewportY;
					t.scrollLines(lines);
					return t.buffer.active.viewportY - before;
				},
				scrollBox(pixels) {
					const before = scroller.scrollTop;
					scroller.scrollTop += pixels;
					return scroller.scrollTop - before;
				},
			}),
		);
		const tapped = () => connection.typing && keys?.focus();
		scroller.addEventListener("click", tapped);
		const following = t.onWriteParsed(() => {
			if (performance.now() - typedAt < FOLLOW_MS) showCursor();
		});
		// The keyboard takes away the lower half of the screen.
		let settled: ReturnType<typeof setTimeout> | undefined;
		const resized = new ResizeObserver(() => {
			if (!connection.typing) return;
			showCursor();
			// Once, after the keyboard has finished sliding or the phone turning.
			clearTimeout(settled);
			settled = setTimeout(() => connection.fitted && requestSize(), 250);
		});
		resized.observe(scroller);
		let first = true;
		connection.view(session, {
			reset(rows, cols, data) {
				t.reset();
				t.resize(cols, rows);
				t.write(data, () => {
					if (!first) return;
					first = false;
					fit();
					// The newest output is at the bottom.
					scroller.scrollTop = scroller.scrollHeight;
				});
			},
			write: (data) => t.write(data),
			resize: (rows, cols) => t.resize(cols, rows),
		});
		return () => {
			stopTouch();
			scroller.removeEventListener("click", tapped);
			following.dispose();
			resized.disconnect();
			clearTimeout(settled);
			connection.leave();
			t.dispose();
		};
	});
</script>

<!-- Keeps the focus, and with it the phone's keyboard, where it is. -->
<header role="toolbar" aria-label="Terminal" tabindex="-1" onmousedown={(e) => connection.typing && e.preventDefault()}>
	<Button variant="ghost" ariaLabel="Back to the list" onclick={onBack}>←</Button>
	<h1>{title}</h1>
	<Button variant={connection.typing ? "primary" : "secondary"} ariaPressed={connection.typing} onclick={toggleTyping}>Type</Button>
	<Button variant="ghost" ariaLabel="Smaller text" onclick={() => zoom(-1)}>A−</Button>
	<Button variant="ghost" ariaLabel="Larger text" onclick={() => zoom(1)}>A+</Button>
	<Button
		variant={connection.fitted ? "primary" : "ghost"}
		ariaPressed={connection.typing ? connection.fitted : undefined}
		onclick={onFit}>Fit</Button
	>
</header>
{#if connection.notice}
	<p class="notice" role="status">
		{connection.notice === "closed"
			? "This terminal was closed on the computer."
			: "The computer did not answer in time. Go back and open the terminal again."}
	</p>
{/if}
<div class="scroller" bind:this={scroller}>
	<div class="holder" bind:this={holder}></div>
</div>
{#if connection.typing}
	<TypingKeys bind:this={keys} {send} modes={() => term!.modes} />
{/if}

<style>
	header {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1);
		border-bottom: var(--border-width-sm) solid var(--color-border);
		background: var(--color-surface);
	}

	/* design.md §7: touch targets of at least 44px. */
	header :global(.btn) {
		min-width: calc(var(--space-1) * 11);
		height: calc(var(--space-1) * 11);
	}

	h1 {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-base);
		line-height: var(--leading-base);
	}

	.notice {
		margin: 0;
		padding: var(--space-3) var(--space-4);
		color: var(--color-warning);
	}

	.scroller {
		flex: 1;
		min-height: 0;
		overflow: auto;
		/* Up and down is touch-scroll.ts's. */
		touch-action: pan-x;
		overscroll-behavior: contain;
	}

	.holder {
		width: max-content;
		/* Quick taps would select words and lines, which leads nowhere here. */
		pointer-events: none;
	}
</style>
