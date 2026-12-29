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
		const visible = room();
		scroller.scrollTop = reveal(cursorY * height, height, scroller.scrollTop, visible.height);
		scroller.scrollLeft = reveal(cursorX * width, width, scroller.scrollLeft, visible.width, true);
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
			rows: Math.floor((room().height * term.rows) / screen.offsetHeight),
			cols: Math.floor((room().width * term.cols) / screen.offsetWidth),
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

	/** What the bars floating over the terminal leave free. */
	function room() {
		const style = getComputedStyle(scroller);
		const space = (a: string, b: string) => (parseFloat(a) || 0) + (parseFloat(b) || 0);
		return {
			width: scroller.clientWidth - space(style.paddingLeft, style.paddingRight),
			height: scroller.clientHeight - space(style.paddingTop, style.paddingBottom),
		};
	}

	function fit() {
		const width = holder.querySelector<HTMLElement>(".xterm-screen")?.offsetWidth;
		if (!term || !width) return;
		const size = ((term.options.fontSize ?? MIN_FIT_FONT) * room().width) / width;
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

<div class="terminal" class:typing={connection.typing}>
	<div class="scroller" bind:this={scroller}>
		<div class="holder" bind:this={holder}></div>
	</div>
	<!-- Keeps the focus, and with it the phone's keyboard, where it is. -->
	<header role="toolbar" aria-label="Terminal" tabindex="-1" onmousedown={(e) => connection.typing && e.preventDefault()}>
		<div class="liquid place">
			<Button variant="ghost" ariaLabel="Back to the list" onclick={onBack}>←</Button>
			<h1>{title}</h1>
		</div>
		<div class="liquid tools">
			<Button variant={connection.typing ? "primary" : "ghost"} ariaPressed={connection.typing} onclick={toggleTyping}>Type</Button>
			<Button variant="ghost" ariaLabel="Smaller text" onclick={() => zoom(-1)}>A−</Button>
			<Button variant="ghost" ariaLabel="Larger text" onclick={() => zoom(1)}>A+</Button>
			<Button
				variant={connection.fitted ? "primary" : "ghost"}
				ariaPressed={connection.typing ? connection.fitted : undefined}
				onclick={onFit}>Fit</Button
			>
		</div>
	</header>
	{#if connection.notice}
		<p class="liquid notice" role="status">
			{connection.notice === "closed"
				? "This terminal was closed on the computer."
				: "The computer did not answer in time. Go back and open the terminal again."}
		</p>
	{/if}
	{#if connection.typing}
		<TypingKeys bind:this={keys} {send} modes={() => term!.modes} />
	{/if}
</div>

<style>
	.terminal {
		/* A floating bar: 44px controls, --space-1 inside, --space-2 outside. */
		--bar-height: calc(var(--space-1) * 13 + var(--space-2) * 2);
		position: relative;
		flex: 1;
		min-height: 0;
	}

	/* The text runs on beneath the glass; the padding lets every line be
	   scrolled clear of it. */
	.scroller {
		position: absolute;
		inset: 0;
		padding: var(--bar-height) var(--space-2) calc(var(--space-2) + env(safe-area-inset-bottom));
		overflow: auto;
		/* Up and down is touch-scroll.ts's. */
		touch-action: pan-x;
		overscroll-behavior: contain;
	}

	.typing .scroller {
		padding-bottom: calc(var(--bar-height) + env(safe-area-inset-bottom));
	}

	.holder {
		width: max-content;
		/* xterm's hidden text field stays where the cursor was and would keep
		   the box tall after the terminal has shrunk. */
		overflow: hidden;
		/* Quick taps would select words and lines, which leads nowhere here. */
		pointer-events: none;
	}

	/* The page's light shows through; see TerminalPane.svelte on why xterm has
	   to be forced. */
	.holder :global(.xterm),
	.holder :global(.xterm-viewport),
	.holder :global(.xterm-screen),
	.holder :global(.xterm-scrollable-element) {
		background-color: transparent !important;
	}

	header {
		position: absolute;
		inset: var(--space-2) var(--space-2) auto;
		z-index: var(--z-sticky);
		display: flex;
		justify-content: space-between;
		gap: var(--space-2);
		/* Between the two pieces of glass the terminal can be touched. */
		pointer-events: none;
	}

	header > div {
		display: flex;
		align-items: center;
		padding: var(--space-1);
		pointer-events: auto;
	}

	.place {
		min-width: 0;
		padding-right: var(--space-4);
	}

	.tools {
		flex: none;
	}

	h1 {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-base);
		line-height: var(--leading-base);
	}

	.notice {
		position: absolute;
		inset: var(--bar-height) var(--space-2) auto;
		z-index: var(--z-sticky);
		margin: 0;
		padding: var(--space-3) var(--space-4);
	}
</style>
