<script lang="ts" module>
	/** Text is chosen in one terminal at a time. */
	let clearChosen: (() => void) | undefined;
</script>

<script lang="ts">
	// FR-24 — one of the computer's terminals on the phone. It keeps
	// the computer's grid size; the phone zooms and pans instead.
	import { onMount, untrack } from "svelte";
	import { Terminal } from "@xterm/xterm";
	import "@xterm/xterm/css/xterm.css";
	import Button from "$lib/components/Button.svelte";
	import { getThemePreset } from "$lib/theme-presets";
	import type { RemoteConnection } from "./connection.svelte";
	import SelectionMarks, { type Marks } from "./SelectionMarks.svelte";
	import { followLongPress, moveEnd, wordAt, type Point, type Range } from "./selection";
	import { TouchScroll, followTouch } from "./touch-scroll";
	import { lastUsedRow, reveal } from "./reveal";
	import Icon from "./Icon.svelte";
	import RemoteStatus from "./RemoteStatus.svelte";
	import type { ProgramState } from "$lib/program-status";

	let { connection, session, label, status, framed, grip = false, alone, active, short = false, onTap, onPaste, onSplit, onEnlarge, onClose }: {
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
		onPaste: (text: string) => void;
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

	let box: HTMLDivElement;
	let scroller: HTMLDivElement;
	let holder: HTMLDivElement;
	let term = $state.raw<Terminal>();
	let typedAt = -Infinity;
	/** After typing, the screen follows the cursor for this long. */
	const FOLLOW_MS = 1500;

	export function send(data: string) {
		typedAt = performance.now();
		clearChoice();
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

	// --- Choosing text (FR-31). xterm.js keeps what is chosen, also while new
	// output moves it; nothing of it is kept here.

	let marks = $state.raw<Marks | null>(null);
	let note = $state<string | null>(null);
	/** A finger rested where there is no word: only pasting is offered. */
	let pasteAt: Point | null = null;
	let noted: ReturnType<typeof setTimeout> | undefined;
	let scroll: TouchScroll;

	/** Room for a bar or a handle, and how close to the edge a finger scrolls. */
	const BAR = 52;
	const HANDLE = 24;
	const EDGE = 28;
	const EDGE_SPEED = 5;

	function clearChoice() {
		pasteAt = null;
		note = null;
		clearTimeout(noted);
		if (term?.hasSelection()) term.clearSelection();
		marks = null;
	}

	function chosen(): Range | null {
		const position = term?.getSelectionPosition();
		if (!term || !position) return null;
		const place = ({ x, y }: Point) => y * term!.cols + x;
		return { start: place(position.start), end: place(position.end) };
	}

	function choose({ start, end }: Range) {
		if (!term) return;
		const now = chosen();
		if (now?.start === start && now.end === end) return;
		term.select(start % term.cols, Math.floor(start / term.cols), end - start);
	}

	/** The letters' grid as it is on the phone's screen now. */
	function grid() {
		const area = holder.querySelector(".xterm-screen")?.getBoundingClientRect();
		if (!term || !area?.width) return null;
		return { area, width: area.width / term.cols, height: area.height / term.rows, first: term.buffer.active.viewportY };
	}

	/** `between`: the gap between two letters that is nearest, for an end. */
	function placeAt({ x, y }: Point, between: boolean): number | null {
		const g = grid();
		if (!term || !g) return null;
		const within = (value: number, max: number) => Math.min(max, Math.max(0, value));
		const row = within(Math.floor((y - g.area.top) / g.height), term.rows - 1);
		const column = (x - g.area.left) / g.width;
		const col = between ? within(Math.round(column), term.cols) : within(Math.floor(column), term.cols - 1);
		return (g.first + row) * term.cols + col;
	}

	/** What the bars floating over the terminal leave free, on the screen. */
	function free() {
		const { top, bottom, left, right } = scroller.getBoundingClientRect();
		const style = getComputedStyle(scroller);
		return { top: top + (parseFloat(style.paddingTop) || 0), bottom: bottom - (parseFloat(style.paddingBottom) || 0), left, right };
	}

	function placeMarks() {
		const range = chosen();
		const g = grid();
		if (!g || !term || (!range && !pasteAt)) {
			marks = null;
			return;
		}
		const frame = box.getBoundingClientRect();
		const visible = free();
		/** Below the letters. An end at the end of a line belongs to that line. */
		const point = (place: number, isEnd: boolean): Point & { seen: boolean } => {
			let [row, col] = [Math.floor(place / term!.cols), place % term!.cols];
			if (isEnd && col === 0) [row, col] = [row - 1, term!.cols];
			const y = g.area.top + (row - g.first + 1) * g.height;
			const x = g.area.left + col * g.width;
			// On the last line there would be no room below.
			const seen = y > visible.top + 1 && y - g.height < visible.bottom - 1 && x >= visible.left - 1 && x <= visible.right + 1;
			return { x: x - frame.left, y: Math.min(y - frame.top, frame.height - HANDLE), seen };
		};
		const [start, end] = range ? [point(range.start, false), point(range.end, true)] : [null, null];
		const [top, bottom] = [visible.top - frame.top, visible.bottom - frame.top - BAR];
		const above = (start ? start.y - g.height : pasteAt!.y - frame.top) - BAR - EDGE / 2;
		const below = (end ? end.y + HANDLE : pasteAt!.y - frame.top) + EDGE / 2;
		const bar = above >= top ? Math.min(above, bottom) : below <= bottom ? Math.max(below, top) : top;
		marks = { start: start?.seen ? start : null, end: end?.seen ? end : null, width: frame.width, text: !!range, bar: Math.max(0, bar) };
	}

	/** Follows a finger, also while it rests at an edge and the text scrolls. */
	let dragging: { from: Point; to: Point; moved: boolean; frame: number; apply: (at: Point) => void } | null = null;

	function drag(from: Point, apply: (at: Point) => void) {
		const step = () => {
			if (!dragging) return;
			const { to, moved } = dragging;
			const visible = free();
			if (moved) {
				if (to.y < visible.top + EDGE) scroll.by(-EDGE_SPEED);
				else if (to.y > visible.bottom - EDGE) scroll.by(EDGE_SPEED);
				if (to.x < visible.left + EDGE / 2) scroller.scrollLeft -= EDGE_SPEED;
				else if (to.x > visible.right - EDGE / 2) scroller.scrollLeft += EDGE_SPEED;
				apply(to);
			}
			dragging.frame = requestAnimationFrame(step);
		};
		drop();
		dragging = { from, to: from, moved: false, frame: requestAnimationFrame(step), apply };
	}

	function dragTo(to: Point) {
		if (!dragging) return;
		dragging.to = to;
		dragging.moved ||= Math.hypot(to.x - dragging.from.x, to.y - dragging.from.y) > 4;
	}

	function drop() {
		if (dragging) cancelAnimationFrame(dragging.frame);
		dragging = null;
	}

	function beginChoice(at: Point) {
		const place = placeAt(at, false);
		if (!term || place === null) return;
		if (clearChosen !== clearChoice) clearChosen?.();
		clearChosen = clearChoice;
		clearChoice();
		const word = wordAt(term.buffer.active, term.cols, place);
		if (word) {
			choose(word);
			drag(at, (to) => {
				const now = placeAt(to, false);
				if (now !== null) choose({ start: Math.min(word.start, now), end: Math.max(word.end, now + 1) });
			});
		} else if (connection.typing) pasteAt = at;
		else return;
		navigator.vibrate?.(10);
		placeMarks();
	}

	function grab(which: "start" | "end", at: Point) {
		const range = chosen();
		const g = grid();
		if (!range || !g || !term) return;
		// The finger holds the handle, not the letters above it.
		const place = which === "start" ? range.start : range.end;
		const atLineEnd = which === "end" && place % term.cols === 0;
		const row = Math.floor(place / term.cols) - (atLineEnd ? 1 : 0);
		const col = atLineEnd ? term.cols : place % term.cols;
		const off = { x: at.x - (g.area.left + col * g.width), y: at.y - (g.area.top + (row - g.first + 0.5) * g.height) };
		let held = which;
		const letters = (p: Point) => ({ x: p.x - off.x, y: p.y - off.y });
		drag(letters(at), (to) => {
			const [now, next] = [chosen(), placeAt(to, true)];
			if (!now || next === null) return;
			const moved = moveEnd(now, held, next);
			held = moved.which;
			choose(moved.range);
		});
		dragHandle = (p) => dragTo(letters(p));
	}
	let dragHandle: (to: Point) => void = () => {};

	function say(text: string, then?: () => void) {
		note = text;
		clearTimeout(noted);
		noted = setTimeout(() => (then ? then() : (note = null)), then ? 1000 : 4000);
	}

	async function copy() {
		try {
			await navigator.clipboard.writeText(term!.getSelection());
			say("Copied", clearChoice);
		} catch {
			say("Your browser did not allow copying.");
		}
	}

	async function paste() {
		try {
			const text = await navigator.clipboard.readText();
			clearChoice();
			if (text) onPaste(text);
		} catch {
			say("Allow this page to read the clipboard in your browser.");
		}
	}

	// Pasting needs Type.
	$effect(() => {
		if (!connection.typing && pasteAt) untrack(clearChoice);
	});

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
		/** The finger that is lifted has chosen text; that is not a tap. */
		let pressed = false;
		const unpress = () => (pressed = false);
		scroller.addEventListener("touchstart", unpress, { passive: true });
		// Before followTouch, see there.
		const stopPress = followLongPress(scroller, {
			begin(at) {
				pressed = true;
				beginChoice(at);
			},
			move: dragTo,
			end: drop,
		});
		scroll = new TouchScroll({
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
		});
		const stopTouch = followTouch(scroller, scroll);
		const tapped = () => {
			if (pressed) return;
			// The first tap only puts the choice away.
			if (marks) clearChoice();
			else onTap();
		};
		const replace = () => (marks || t.hasSelection()) && placeMarks();
		const choosing = [t.onSelectionChange(placeMarks), t.onRender(replace)];
		scroller.addEventListener("click", tapped);
		const scrolled = () => {
			atEnd = Math.abs(scroller.scrollTop - end) < 2;
			replace();
		};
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
			replace();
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
			stopPress();
			drop();
			clearTimeout(noted);
			if (clearChosen === clearChoice) clearChosen = undefined;
			scroller.removeEventListener("touchstart", unpress);
			for (const listener of choosing) listener.dispose();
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
	<div class="box" bind:this={box}>
		<div class="scroller" bind:this={scroller}>
			<div class="holder" bind:this={holder}></div>
		</div>
		{#if marks}
			<SelectionMarks
				{marks}
				{note}
				canPaste={connection.typing}
				onGrab={grab}
				onDrag={(to) => dragHandle(to)}
				onDrop={drop}
				onCopy={copy}
				onPaste={paste}
			/>
		{/if}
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
		/* xterm.js puts chosen letters on a layer, which must stay below the handles. */
		isolation: isolate;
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
