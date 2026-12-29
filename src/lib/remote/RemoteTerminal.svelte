<script lang="ts">
	// FR-24 — one of the computer's terminals on the phone. It keeps
	// the computer's grid size; the phone zooms and pans instead.
	import { onMount, untrack } from "svelte";
	import { Terminal } from "@xterm/xterm";
	import "@xterm/xterm/css/xterm.css";
	import Button from "$lib/components/Button.svelte";
	import { getThemePreset } from "$lib/theme-presets";
	import type { RemoteConnection } from "./connection.svelte";
	import { TouchScroll, followTouch } from "./touch-scroll";
	import { lastUsedRow, reveal } from "./reveal";
	import Icon from "./Icon.svelte";
	import RemoteStatus from "./RemoteStatus.svelte";
	import type { ProgramState } from "$lib/program-status";

	let { connection, session, label, status, framed, grip = false, alone, active, short = false, onTap, onSplit, onEnlarge, onClose }: {
		connection: RemoteConnection;
		session: string;
		label: string;
		status: ProgramState | undefined;
		/** With a frame, its name and its buttons. */
		framed: boolean;
		/** The caption is what a finger scrolls the column of panes with. */
		grip?: boolean;
		/** The only one on screen. */
		alone: boolean;
		/** Gets what is typed. */
		active: boolean;
		/** The keyboard leaves only a few lines. */
		short?: boolean;
		onTap: () => void;
		onSplit: () => void;
		onEnlarge: () => void;
		onClose: () => void;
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
	let typedAt = -Infinity;
	/** After typing, the screen follows the cursor for this long. */
	const FOLLOW_MS = 1500;

	export function send(data: string) {
		typedAt = performance.now();
		term?.scrollToBottom();
		connection.input(session, data);
	}

	/** Of the program in the terminal, now. */
	export function modes() {
		return term!.modes;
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

	/** Where showEnd() left the box; elsewhere, the user has moved it. */
	let end = 0;
	/** Noted when it moves: Chrome may move it back to an older place when its
	 *  height changes, which must not count as the user's doing. */
	let atEnd = true;

	/** Moves the box down to the newest output, but not past it. */
	function showEnd() {
		const screen = holder.querySelector<HTMLElement>(".xterm-screen");
		if (!term || !screen) return;
		const height = screen.offsetHeight / term.rows;
		scroller.scrollTop = Math.max(0, (lastUsedRow(term.buffer.active, term.rows) + 1) * height - room().height);
		end = scroller.scrollTop;
		atEnd = true;
	}

	$effect(() => {
		if (term) term.options.cursorInactiveStyle = connection.typing && active ? "block" : "outline";
	});

	// Small letters while there is room for only a few lines.
	$effect(() => {
		const size = term?.options.fontSize;
		if (!short || !size) return;
		untrack(fit);
		showCursor();
		return () => setFont(size);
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

	export function zoom(delta: number) {
		setFont((term?.options.fontSize ?? MIN_FIT_FONT) + delta);
		if (connection.fitted(session)) requestSize();
	}

	/** As many rows and columns as the screen has room for. */
	function requestSize() {
		const screen = holder.querySelector<HTMLElement>(".xterm-screen");
		if (!term || !screen?.offsetWidth) return;
		connection.fit(session, {
			rows: Math.floor((room().height * term.rows) / screen.offsetHeight),
			cols: Math.floor((room().width * term.cols) / screen.offsetWidth),
		});
	}

	/** Without typing only the text changes; while typing the computer's
	 *  terminal takes the phone's shape, so nothing needs panning. */
	export function toggleFit() {
		if (!connection.typing) return fit();
		if (connection.fitted(session)) return connection.fit(session, null);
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
		setFont(short ? MIN_FIT_FONT : Math.max(MIN_FIT_FONT, Math.floor(size * 2) / 2));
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
		const tapped = () => onTap();
		scroller.addEventListener("click", tapped);
		const scrolled = () => (atEnd = Math.abs(scroller.scrollTop - end) < 2);
		scroller.addEventListener("scroll", scrolled);
		let frame: number | undefined;
		const following = t.onWriteParsed(() => {
			if (performance.now() - typedAt < FOLLOW_MS) return showCursor();
			// Once per frame, however fast the output comes.
			frame ??= requestAnimationFrame(() => {
				frame = undefined;
				if (atEnd) showEnd();
			});
		});
		// The keyboard takes away the lower half of the screen.
		let settled: ReturnType<typeof setTimeout> | undefined;
		let width = scroller.clientWidth;
		const resized = new ResizeObserver(() => {
			// Turned, enlarged or moved: a different place needs a different size.
			if (scroller.clientWidth !== width) {
				width = scroller.clientWidth;
				if (!connection.fitted(session)) fit();
				showEnd();
			} else if (atEnd) showEnd();
			if (!connection.typing || !active) return;
			showCursor();
			// Once, after the keyboard has finished sliding or the phone turning.
			clearTimeout(settled);
			settled = setTimeout(() => connection.fitted(session) && !short && requestSize(), 250);
		});
		resized.observe(scroller);
		let first = true;
		const leave = connection.view(session, {
			reset(rows, cols, data) {
				t.reset();
				t.resize(cols, rows);
				t.write(data, () => {
					if (!first) return;
					first = false;
					fit();
					showEnd();
				});
			},
			write: (data) => t.write(data),
			resize: (rows, cols) => t.resize(cols, rows),
		});
		return () => {
			stopTouch();
			scroller.removeEventListener("click", tapped);
			scroller.removeEventListener("scroll", scrolled);
			following.dispose();
			if (frame !== undefined) cancelAnimationFrame(frame);
			resized.disconnect();
			clearTimeout(settled);
			leave();
			t.dispose();
		};
	});
</script>

<div class="terminal" class:framed class:active>
	{#if framed}
		<div class="caption" class:grip>
			<!-- The whole pane can be tapped; this is the same for a keyboard. -->
			<button type="button" class="choose" aria-current={active || undefined} onclick={onTap}>
				<span class="label">{label}</span>
				<RemoteStatus {status} />
			</button>
			{#if connection.typing}
				<!-- Keeps the focus, and with it the phone's keyboard, where it is. -->
				<button
					type="button"
					class="tool"
					aria-label="New pane beside {label}"
					disabled={!!connection.adding && !connection.adding.failed}
					onmousedown={(e) => e.preventDefault()}
					onclick={onSplit}><Icon name="plus" /></button
				>
			{/if}
			{#if !alone}
				<button type="button" class="tool" aria-label="Show only {label}" onclick={onEnlarge}><Icon name="enlarge" /></button>
			{/if}
			{#if connection.typing}
				<button type="button" class="tool" aria-label="Close {label}" onmousedown={(e) => e.preventDefault()} onclick={onClose}><Icon name="close" /></button>
			{/if}
		</div>
	{/if}
	<div class="box">
		<div class="scroller" bind:this={scroller}>
			<div class="holder" bind:this={holder}></div>
		</div>
		{#if connection.notices[session]}
			<div class="liquid notice" role="status">
				<p>
					{connection.notices[session] === "closed"
						? "This terminal was closed on the computer."
						: "The computer did not answer in time."}
				</p>
				<Button variant="ghost" onclick={() => connection.retry(session)}>Try again</Button>
			</div>
		{:else if connection.adding?.failed && connection.adding.session === session}
			<div class="liquid notice" role="status">
				<p>The new pane did not open. Check your computer.</p>
				<Button variant="ghost" onclick={onSplit}>Try again</Button>
			</div>
		{/if}
	</div>
</div>

<style>
	.terminal {
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		height: 100%;
	}

	.framed {
		border: var(--border-width-sm) solid var(--color-border-strong);
		border-radius: var(--radius-md);
		overflow: hidden;
	}

	.framed.active {
		border-color: var(--color-text);
	}

	/* Not glass: it would be a second layer on nothing. */
	.caption {
		display: flex;
		flex: none;
		height: var(--space-8);
		background: var(--color-surface);
	}

	.grip {
		height: calc(var(--space-1) * 11);
	}

	.caption button {
		padding: 0 var(--space-2);
		border: 0;
		background: transparent;
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-xs);
		text-align: left;
	}

	.choose {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex: 1;
		min-width: 0;
	}

	.caption .tool {
		position: relative;
		z-index: 1;
		flex: none;
		display: flex;
		align-items: center;
		justify-content: center;
		width: calc(var(--space-1) * 11);
	}

	/* Beside --text-xs, the full size of Icon.svelte outweighs the name. */
	.caption .tool :global(svg) {
		width: var(--space-4);
		height: var(--space-4);
	}

	/* 44px to touch, reaching a little into the terminal. */
	.tool::after {
		content: "";
		position: absolute;
		inset: 0 0 calc(var(--space-3) * -1);
	}

	.grip .tool::after {
		inset: 0;
	}

	.caption .tool:disabled {
		opacity: 0.5;
	}

	.caption button:active {
		background: var(--liquid-press);
	}

	.caption button:focus-visible {
		outline: var(--border-width-md) solid var(--color-text);
		outline-offset: calc(var(--border-width-md) * -1);
	}

	.label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.box {
		position: relative;
		flex: 1;
		min-height: 0;
	}

	/* Alone, the text runs on beneath the glass; the padding lets every line
	   be scrolled clear of it. */
	.scroller {
		position: absolute;
		inset: 0;
		padding: var(--clear-top, var(--space-1)) var(--space-2) var(--clear-bottom, var(--space-1));
		overflow: auto;
		/* Up and down is touch-scroll.ts's. */
		touch-action: pan-x;
		overscroll-behavior: contain;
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

	.notice {
		position: absolute;
		inset: var(--clear-top, var(--space-2)) var(--space-2) auto;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-1) var(--space-1) var(--space-1) var(--space-4);
	}

	p {
		margin: 0;
	}
</style>
