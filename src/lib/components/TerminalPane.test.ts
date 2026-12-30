import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, screen } from "@testing-library/svelte";

// This suite covers what jsdom *can* verify: that the initial fit() is
// deferred rather than synchronous. It cannot reproduce the real browser
// layout race that motivated the fix (jsdom has no real layout engine —
// getBoundingClientRect always returns zeros), so it is not a substitute for
// manually verifying the actual rendered terminal fills its pane.

const fitMock = vi.fn();
const proposeDimensionsMock = vi.fn();
const openMock = vi.fn();
const disposeMock = vi.fn();
let onDataCallback: ((data: string) => void) | undefined;
let onKeyCallback: (() => void) | undefined;
let keyEventHandler: ((event: KeyboardEvent) => boolean) | undefined;
let wheelEventHandler: ((event: WheelEvent) => boolean) | undefined;
let resizeObserverCallback: (() => void) | undefined;
let onBufferChangeCallback: (() => void) | undefined;
const getSelectionMock = vi.fn();
const pasteMock = vi.fn();
const refreshMock = vi.fn();
let userInputCallback: (() => void) | undefined;
const termInstance = {
	_core: { coreService: { onUserInput: (cb: () => void) => (userInputCallback = cb) } },
	loadAddon: vi.fn(),
	open: openMock,
	parser: { registerOscHandler: vi.fn(), registerEscHandler: vi.fn(), registerCsiHandler: vi.fn() },
	onData: vi.fn((cb: (data: string) => void) => {
		onDataCallback = cb;
	}),
	onKey: vi.fn((cb: () => void) => {
		onKeyCallback = cb;
	}),
	dispose: disposeMock,
	focus: vi.fn(),
	refresh: refreshMock,
	write: vi.fn(),
	attachCustomKeyEventHandler: vi.fn((handler: (event: KeyboardEvent) => boolean) => {
		keyEventHandler = handler;
	}),
	attachCustomWheelEventHandler: vi.fn((handler: (event: WheelEvent) => boolean) => {
		wheelEventHandler = handler;
	}),
	getSelection: getSelectionMock,
	clearSelection: vi.fn(),
	hasSelection: () => !!getSelectionMock(),
	modes: { mouseTrackingMode: "none" as string },
	paste: pasteMock,
	rows: 24,
	cols: 80,
	resize: vi.fn(),
	// `buffer.active.type` is what `fitTerminal` branches on (normal shell vs
	// a full-screen TUI on the alternate screen); `onBufferChange` is how the
	// pane learns the buffer flipped and the grid needs refitting.
	buffer: {
		active: { type: "normal" as "normal" | "alternate" },
		onBufferChange: vi.fn((cb: () => void) => {
			onBufferChangeCallback = cb;
			return { dispose: vi.fn() };
		}),
	},
	options: {} as { theme?: unknown; fontSize?: number; scrollback?: number },
};

vi.mock("@xterm/xterm", () => ({
	Terminal: vi.fn(function Terminal() {
		return termInstance;
	}),
}));

vi.mock("@xterm/addon-fit", () => ({
	FitAddon: vi.fn(function FitAddon() {
		return { fit: fitMock, proposeDimensions: proposeDimensionsMock };
	}),
}));

let webLinksHandler: ((event: MouseEvent, uri: string) => void) | undefined;
vi.mock("@xterm/addon-web-links", () => ({
	WebLinksAddon: vi.fn(function WebLinksAddon(handler: (event: MouseEvent, uri: string) => void) {
		webLinksHandler = handler;
		return {};
	}),
}));

const findNextMock = vi.fn();
const findPreviousMock = vi.fn();
const clearDecorationsMock = vi.fn();
const searchDisposeMock = vi.fn();
let searchResultsCallback: ((r: { resultIndex: number; resultCount: number }) => void) | undefined;
vi.mock("@xterm/addon-search", () => ({
	SearchAddon: vi.fn(function SearchAddon() {
		return {
			findNext: findNextMock,
			findPrevious: findPreviousMock,
			clearDecorations: clearDecorationsMock,
			dispose: searchDisposeMock,
			onDidChangeResults: (cb: typeof searchResultsCallback) => {
				searchResultsCallback = cb;
			},
		};
	}),
}));

const openUrlMock = vi.fn().mockResolvedValue(undefined);
vi.mock("@tauri-apps/plugin-opener", () => ({
	openUrl: (...args: unknown[]) => openUrlMock(...args),
}));

const listenMock = vi.fn().mockResolvedValue(() => {});
vi.mock("@tauri-apps/api/event", () => ({
	listen: (...args: unknown[]) => listenMock(...args),
}));

const writeTextMock = vi.fn().mockResolvedValue(undefined);
const readTextMock = vi.fn().mockResolvedValue("");
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
	writeText: (...args: unknown[]) => writeTextMock(...args),
	readText: (...args: unknown[]) => readTextMock(...args),
}));

const resizeTerminalMock = vi.fn();
const writeTerminalMock = vi.fn();
const attachTerminalMock = vi.fn();
vi.mock("$lib/api", () => ({
	resizeTerminal: (...args: unknown[]) => resizeTerminalMock(...args),
	writeTerminal: (...args: unknown[]) => writeTerminalMock(...args),
	attachTerminal: (...args: unknown[]) => attachTerminalMock(...args),
	runningCommands: async () => ["claude"],
}));

const preserveSoftWrapOnEraseMock = vi.fn().mockReturnValue(true);
vi.mock("$lib/terminal-wrap", () => ({
	preserveSoftWrapOnErase: (...args: unknown[]) => preserveSoftWrapOnEraseMock(...args),
}));

import TerminalPane from "./TerminalPane.svelte";
import { Terminal } from "@xterm/xterm";
import { settingsStore } from "$lib/stores/settings.svelte";
import { DEFAULT_KEYBINDINGS } from "$lib/keybindings";
import { __resetTerminalRegistryForTests } from "$lib/terminal-registry";
import { setPhoneSize } from "$lib/phone-size.svelte";
import { terminalStore } from "$lib/stores/terminal.svelte";

beforeEach(() => {
	// This suite reuses the literal sessionId "s1" across almost every test —
	// the registry is a module-level singleton (by design, see
	// terminal-registry.ts), so without this reset, test #2 would silently
	// "reuse" test #1's mock handle instead of creating a fresh one.
	__resetTerminalRegistryForTests();
	settingsStore.themePreset = "app-default";
	settingsStore.themeMode = "dark";
	settingsStore.scrollbackLines = 5000;
	settingsStore.keybindings = { ...DEFAULT_KEYBINDINGS };
	termInstance.options = {};
	(Terminal as unknown as ReturnType<typeof vi.fn>).mockClear();
	termInstance.loadAddon.mockClear();
	fitMock.mockClear();
	proposeDimensionsMock.mockReset();
	proposeDimensionsMock.mockReturnValue({ cols: 80, rows: 24 });
	termInstance.resize.mockClear();
	termInstance.buffer.onBufferChange.mockClear();
	termInstance.buffer.active.type = "normal";
	onBufferChangeCallback = undefined;
	openMock.mockClear();
	resizeTerminalMock.mockClear();
	resizeTerminalMock.mockReset();
	resizeTerminalMock.mockResolvedValue(undefined);
	writeTerminalMock.mockClear();
	writeTerminalMock.mockReset();
	writeTerminalMock.mockResolvedValue(undefined);
	writeTextMock.mockClear();
	writeTextMock.mockReset();
	writeTextMock.mockResolvedValue(undefined);
	readTextMock.mockClear();
	readTextMock.mockReset();
	readTextMock.mockResolvedValue("");
	getSelectionMock.mockReset();
	findNextMock.mockReset();
	findPreviousMock.mockReset();
	clearDecorationsMock.mockReset();
	searchDisposeMock.mockReset();
	searchResultsCallback = undefined;
	pasteMock.mockClear();
	refreshMock.mockClear();
	listenMock.mockClear();
	listenMock.mockResolvedValue(() => {});
	attachTerminalMock.mockReset();
	attachTerminalMock.mockResolvedValue(undefined);
	openUrlMock.mockClear();
	openUrlMock.mockReset();
	openUrlMock.mockResolvedValue(undefined);
	onDataCallback = undefined;
	onKeyCallback = undefined;
	keyEventHandler = undefined;
	wheelEventHandler = undefined;
	webLinksHandler = undefined;
	resizeObserverCallback = undefined;
	// Reduce requestAnimationFrame to a fake-timer-controllable primitive
	// rather than relying on sinon's rAF-specific fake-timer support.
	vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
	// jsdom has no ResizeObserver; TerminalPane only needs .observe()/.disconnect() to exist.
	// The callback is captured (not just a no-op) so tests can simulate the
	// browser firing a real resize notification, e.g. the display:none <->
	// flex flip TerminalArea.svelte does when backgrounding/foregrounding a
	// tab (see the "background/foreground gating" describe block below).
	vi.stubGlobal(
		"ResizeObserver",
		vi.fn(function ResizeObserver(callback: () => void) {
			resizeObserverCallback = callback;
			return { observe: vi.fn(), disconnect: vi.fn() };
		}),
	);
	vi.useFakeTimers();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("TerminalPane — initial fit timing (see the code comment above the fix for the full rationale)", () => {
	it("opens the terminal into its container on mount", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		expect(openMock).toHaveBeenCalledOnce();
	});

	it("loads the fit and web-links addons, never @xterm/addon-webgl (ADR-0006 revisit: WebGL creates a healthy context but never actually paints — debugger session 2026-07-21, see docs/qa/test-plan.md §5.1)", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		expect(termInstance.loadAddon).toHaveBeenCalledTimes(2);
	});

	it("regression: installs the soft-wrap-on-erase fix on the new terminal, so a long zsh command copies as one line (debugger session 2026-10-05, see terminal-wrap.ts)", () => {
		preserveSoftWrapOnEraseMock.mockClear();
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		expect(preserveSoftWrapOnEraseMock).toHaveBeenCalledExactlyOnceWith(termInstance);
	});

	it("does NOT call fit() synchronously on mount", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		expect(fitMock).not.toHaveBeenCalled();
	});

	it("calls fit() and reports the resulting size to the backend once layout has had a chance to settle", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		expect(fitMock).toHaveBeenCalledOnce();
		expect(resizeTerminalMock).toHaveBeenCalledWith("s1", 24, 80);
	});
});

describe("TerminalPane — keystroke write ordering (regression: typed characters arrived at the PTY out of order, showing up as scrambled/garbled input)", () => {
	// Each keystroke's writeTerminal() call is an independent Tauri IPC
	// round-trip with no ordering guarantee relative to other in-flight
	// calls (sync commands are dispatched onto a thread pool on the Rust
	// side). Firing one call per keystroke without sequencing let fast
	// typing reach the PTY in whatever order the backend happened to
	// schedule them, not the order the user typed them.
	it("does not send the next keystroke's write until the previous one has resolved", async () => {
		let resolveFirst: () => void = () => {};
		writeTerminalMock.mockImplementation((_sessionId: string, data: string) => {
			if (data === "a") return new Promise<void>((res) => { resolveFirst = res; });
			return Promise.resolve();
		});

		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync(); // let the initial resize resolve so the write queue opens
		expect(onDataCallback).toBeDefined();

		onDataCallback!("a");
		onDataCallback!("b");
		await Promise.resolve();
		await Promise.resolve();

		// "b" must still be queued behind "a" — sending it early is exactly
		// what let the backend interleave/reorder the two writes.
		expect(writeTerminalMock).toHaveBeenCalledTimes(1);
		expect(writeTerminalMock).toHaveBeenNthCalledWith(1, "s1", "a");

		resolveFirst();
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(writeTerminalMock).toHaveBeenCalledTimes(2);
		expect(writeTerminalMock).toHaveBeenNthCalledWith(2, "s1", "b");
	});
});

describe("TerminalPane — initial-resize gating (regression: keystrokes typed right after mount, in a fast/release build, reached the PTY before it was resized from its hardcoded 80x24 default, desyncing the shell's own cursor math)", () => {
	it("does not relay a keystroke to the backend until the first resize has been confirmed applied", async () => {
		let resolveResize: () => void = () => {};
		resizeTerminalMock.mockImplementation(
			() => new Promise<void>((res) => { resolveResize = res; }),
		);

		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync(); // let the double-rAF fire, triggering the initial resize call
		expect(resizeTerminalMock).toHaveBeenCalledWith("s1", 24, 80);
		expect(onDataCallback).toBeDefined();

		// User types immediately, before the resize round-trip has resolved —
		// exactly what a snappy release build makes possible.
		onDataCallback!("t");
		await Promise.resolve();
		await Promise.resolve();

		expect(writeTerminalMock).not.toHaveBeenCalled();

		resolveResize();
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(writeTerminalMock).toHaveBeenCalledWith("s1", "t");
	});
});

describe("TerminalPane — Copy as paragraph (shortcut) and the right-click menu", () => {
	const WRAPPED = "  baris satu yang\n  lanjutannya di sini";
	const JOINED = "baris satu yang lanjutannya di sini";

	function altCopy(): KeyboardEvent {
		return { type: "keydown", ctrlKey: true, altKey: true, shiftKey: false, code: "KeyC", preventDefault: vi.fn() } as unknown as KeyboardEvent;
	}

	it("Ctrl+Alt+C copies the selection with hard-wrapped lines re-joined", () => {
		getSelectionMock.mockReturnValue(WRAPPED);
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		const handled = keyEventHandler!(altCopy());
		expect(handled).toBe(false);
		expect(writeTextMock).toHaveBeenCalledWith(JOINED);
	});

	it("plain Ctrl+Shift+C still copies verbatim (no joining)", () => {
		getSelectionMock.mockReturnValue(WRAPPED);
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		keyEventHandler!({ type: "keydown", ctrlKey: true, shiftKey: true, code: "KeyC", preventDefault: vi.fn() } as unknown as KeyboardEvent);
		expect(writeTextMock).toHaveBeenCalledWith(WRAPPED);
	});

	it("right-click with a selection offers Copy and Paste, and Copy keeps the lines as they are", async () => {
		getSelectionMock.mockReturnValue(WRAPPED);
		const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await fireEvent.contextMenu(container.querySelector(".pane")!);
		expect(screen.getByRole("menuitem", { name: "Copy" })).toBeTruthy();
		expect(screen.getByRole("menuitem", { name: "Paste" })).toBeTruthy();
		expect(screen.queryByRole("menuitem", { name: "Copy as paragraph" })).toBeNull();
		await fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
		expect(writeTextMock).toHaveBeenCalledWith(WRAPPED);
	});

	it("returns keyboard focus to the terminal after a menu item is chosen (the menu's button unmounts, which would otherwise leave focus on <body>)", async () => {
		getSelectionMock.mockReturnValue(WRAPPED);
		const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		termInstance.focus.mockClear();
		await fireEvent.contextMenu(container.querySelector(".pane")!);
		await fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
		expect(termInstance.focus).toHaveBeenCalled();
	});

	it("right-click without a selection offers only Paste", async () => {
		getSelectionMock.mockReturnValue("");
		const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await fireEvent.contextMenu(container.querySelector(".pane")!);
		expect(screen.queryByRole("menuitem", { name: "Copy" })).toBeNull();
		expect(screen.getByRole("menuitem", { name: "Paste" })).toBeTruthy();
	});

	it("right-click is left to a full-screen app that tracks the mouse", async () => {
		getSelectionMock.mockReturnValue(WRAPPED);
		termInstance.modes.mouseTrackingMode = "any";
		try {
			const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
			await fireEvent.contextMenu(container.querySelector(".pane")!);
			expect(screen.queryByRole("menuitem", { name: "Paste" })).toBeNull();
		} finally {
			termInstance.modes.mouseTrackingMode = "none";
		}
	});
});

describe("TerminalPane — Ctrl+Shift+C/V clipboard shortcuts", () => {
	function keydown(code: string, overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
		return {
			type: "keydown",
			ctrlKey: true,
			shiftKey: true,
			code,
			preventDefault: vi.fn(),
			...overrides,
		} as unknown as KeyboardEvent;
	}

	it("Ctrl+Shift+C copies the current selection and swallows the keystroke", async () => {
		getSelectionMock.mockReturnValue("selected text");
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		expect(keyEventHandler).toBeDefined();

		const handled = keyEventHandler!(keydown("KeyC"));

		expect(handled).toBe(false);
		expect(writeTextMock).toHaveBeenCalledWith("selected text");
	});

	it("Ctrl+Shift+C with no selection does not touch the clipboard", () => {
		getSelectionMock.mockReturnValue("");
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		keyEventHandler!(keydown("KeyC"));

		expect(writeTextMock).not.toHaveBeenCalled();
	});

	it("Ctrl+Shift+V reads the clipboard and hands it to term.paste() (not a raw write) so bracketed-paste mode applies", async () => {
		readTextMock.mockResolvedValue("pasted text");
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync(); // let the initial resize resolve so the write queue opens

		const handled = keyEventHandler!(keydown("KeyV"));
		await vi.runAllTimersAsync();

		expect(handled).toBe(false);
		expect(pasteMock).toHaveBeenCalledWith("pasted text");
	});

	it("Ctrl+Shift+V with an empty clipboard does not call term.paste()", async () => {
		readTextMock.mockResolvedValue("");
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		keyEventHandler!(keydown("KeyV"));
		await vi.runAllTimersAsync();

		expect(pasteMock).not.toHaveBeenCalled();
	});

	it("regression: Ctrl+Shift+V calls preventDefault so the webview's own native paste action can't ALSO fire and insert the clipboard text a second time (xterm.js registers its own built-in `paste` listener on the hidden textarea, independent of this custom key handler)", async () => {
		readTextMock.mockResolvedValue("pasted text");
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		const event = keydown("KeyV");
		keyEventHandler!(event);
		await vi.runAllTimersAsync();

		expect(event.preventDefault).toHaveBeenCalled();
	});

	it("regression: Ctrl+Shift+C also calls preventDefault, for the same reason (own the keydown fully once handled)", () => {
		getSelectionMock.mockReturnValue("selected text");
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		const event = keydown("KeyC");
		keyEventHandler!(event);

		expect(event.preventDefault).toHaveBeenCalled();
	});

	it("does not intercept a plain Ctrl+C (SIGINT stays untouched)", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		const handled = keyEventHandler!(keydown("KeyC", { shiftKey: false }));

		expect(handled).toBe(true);
		expect(writeTextMock).not.toHaveBeenCalled();
	});
});

describe("TerminalPane — FR-13 theme presets", () => {
	it("constructs the terminal with the currently-selected preset's full Theme", () => {
		settingsStore.themePreset = "dracula";
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		expect(Terminal).toHaveBeenCalledWith(expect.objectContaining({ theme: expect.objectContaining({ background: "#282A36" }) }));
	});

	it("applies a newly-selected preset to an already-open pane immediately (no remount)", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		expect(Terminal).toHaveBeenCalledTimes(1);

		settingsStore.themePreset = "nord";
		await vi.runAllTimersAsync();

		expect(termInstance.options.theme).toMatchObject({ background: "#2E3440" });
		expect(Terminal).toHaveBeenCalledTimes(1); // still the same instance — not recreated
	});
});

describe("TerminalPane — App Default follows the chrome theme (design.md §4.5a, §9 rule 11)", () => {
	it("constructs with the light App Default variant when chrome is light", () => {
		settingsStore.themePreset = "app-default";
		settingsStore.themeMode = "light";
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		expect(Terminal).toHaveBeenCalledWith(
			expect.objectContaining({ theme: expect.objectContaining({ background: "#F3F4F7" }) }),
		);
	});

	/** The whole point of the coupling: switching Appearance must repaint an
	 *  already-open pane, without reopening the session. */
	it("repaints an already-open pane when the chrome theme switches (no remount)", async () => {
		settingsStore.themePreset = "app-default";
		settingsStore.themeMode = "dark";
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		expect(termInstance.options.theme).toMatchObject({ background: "#0D0F14" });

		settingsStore.themeMode = "light";
		await vi.runAllTimersAsync();

		expect(termInstance.options.theme).toMatchObject({ background: "#F3F4F7" });
		expect(Terminal).toHaveBeenCalledTimes(1); // same instance — not recreated
	});

	it("tells a running program that asked (mode 2031) that the terminal turned light", async () => {
		settingsStore.themePreset = "app-default";
		settingsStore.themeMode = "dark";
		termInstance.parser.registerCsiHandler.mockClear();
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		const setMode = termInstance.parser.registerCsiHandler.mock.calls.find(([id]) => id.final === "h")![1];
		setMode([2031]);

		settingsStore.themeMode = "light";
		await vi.runAllTimersAsync();

		expect(writeTerminalMock).toHaveBeenCalledWith("s1", "\x1b[?997;2n");
	});

	/** design.md §8: only App Default follows the theme. A named palette is
	 *  chosen by name and must survive a chrome-theme switch untouched. */
	it("leaves an explicitly-chosen palette alone when the chrome theme switches", async () => {
		settingsStore.themePreset = "dracula";
		settingsStore.themeMode = "dark";
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		settingsStore.themeMode = "light";
		await vi.runAllTimersAsync();

		expect(termInstance.options.theme).toMatchObject({ background: "#282A36" });
	});

	it("renders a light preset chosen explicitly under dark chrome — the documented accepted-risk combination", async () => {
		settingsStore.themePreset = "solarized-light";
		settingsStore.themeMode = "dark";
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		expect(termInstance.options.theme).toMatchObject({ background: "#FDF6E3" });
	});
});

describe("TerminalPane — FR-15 pane background placement (regression: the pane's own padding band rendered fully see-through to the desktop, showing as a transparent gutter between the focus outline and the terminal content — the FR-15 work moved the background onto the inner .xterm-container, but `.pane` is the element that carries `padding` and the border, so the padding band it created was left unpainted by anything)", () => {
	it("paints the background on the bordered .pane (which also covers the sub-cell remainder now that padding is 0, design v3.3), not on an inner child", () => {
		settingsStore.themePreset = "dracula";
		settingsStore.windowTransparency = 0;
		const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		const pane = container.querySelector(".pane") as HTMLElement;
		const xtermContainer = container.querySelector(".xterm-container") as HTMLElement;

		expect(pane.style.backgroundColor).toBeTruthy();
		// The inner container must NOT also paint it: at a translucent
		// transparency setting two stacked layers of the same rgba() compose
		// into a visibly more opaque terminal than the configured alpha.
		expect(xtermContainer.style.backgroundColor).toBe("");
	});

	it("carries the alpha through to the bordered .pane when transparency is on", () => {
		settingsStore.themePreset = "dracula";
		settingsStore.windowTransparency = 1;
		const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		const pane = container.querySelector(".pane") as HTMLElement;

		expect(pane.style.backgroundColor).toBe("rgba(40, 42, 54, 0.64)");
	});
});

describe("TerminalPane — FR-13 rebindable clipboard shortcuts", () => {
	it("uses the currently-bound combo, not a hardcoded Ctrl+Shift+C/V, once the user has rebound it", async () => {
		settingsStore.keybindings = { ...settingsStore.keybindings, "clipboard.paste": "Alt+Shift+P" };
		readTextMock.mockResolvedValue("pasted text");
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		// The old default no longer triggers paste...
		const oldDefaultEvent = {
			type: "keydown",
			ctrlKey: true,
			shiftKey: true,
			code: "KeyV",
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		const oldHandled = keyEventHandler!(oldDefaultEvent);
		expect(oldHandled).toBe(true);
		expect(pasteMock).not.toHaveBeenCalled();

		// ...but the newly-bound combo does.
		const event = { type: "keydown", altKey: true, shiftKey: true, code: "KeyP", preventDefault: vi.fn() } as unknown as KeyboardEvent;
		const handled = keyEventHandler!(event);
		await vi.runAllTimersAsync();

		expect(handled).toBe(false);
		expect(event.preventDefault).toHaveBeenCalled();
		expect(pasteMock).toHaveBeenCalledWith("pasted text");
	});
});

describe("TerminalPane — FR-13 follow-up: zoom in/out (terminal.zoomIn/zoomOut)", () => {
	function ctrlKey(code: string): KeyboardEvent {
		return { type: "keydown", ctrlKey: true, code, preventDefault: vi.fn() } as unknown as KeyboardEvent;
	}

	it("Ctrl+= increases the font size, re-fits, and reports the new size to the backend", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		fitMock.mockClear();
		resizeTerminalMock.mockClear();

		const event = ctrlKey("Equal");
		const handled = keyEventHandler!(event);

		expect(handled).toBe(false);
		expect(event.preventDefault).toHaveBeenCalled();
		expect(termInstance.options.fontSize).toBe(14);
		expect(fitMock).toHaveBeenCalledOnce();
		expect(resizeTerminalMock).toHaveBeenCalledWith("s1", 24, 80);
	});

	it("Ctrl+- decreases the font size", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		keyEventHandler!(ctrlKey("Minus"));

		expect(termInstance.options.fontSize).toBe(12);
	});

	it("clamps at the maximum font size instead of growing indefinitely", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		for (let i = 0; i < 30; i++) keyEventHandler!(ctrlKey("Equal"));

		expect(termInstance.options.fontSize).toBe(32);
	});

	it("clamps at the minimum font size instead of shrinking to zero/negative", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		for (let i = 0; i < 30; i++) keyEventHandler!(ctrlKey("Minus"));

		expect(termInstance.options.fontSize).toBe(8);
	});

	it("does not re-fit once already clamped (no-op past the limit)", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		for (let i = 0; i < 19; i++) keyEventHandler!(ctrlKey("Equal")); // reach the max (13 -> 32)
		fitMock.mockClear();

		keyEventHandler!(ctrlKey("Equal")); // one more, already at max

		expect(fitMock).not.toHaveBeenCalled();
	});

	// Regression (code review B1): must go through xterm's own
	// attachCustomWheelEventHandler hook, not a separate DOM `wheel` listener
	// on an ancestor element — an ancestor's bubble-phase handler runs too
	// late to stop xterm's own default wheel handling (buffer scroll, or —
	// with no scrollback — literal arrow-key sequences sent to the shell).
	it("registers via term.attachCustomWheelEventHandler, not a template DOM listener", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		expect(wheelEventHandler).toBeDefined();
	});

	it("Ctrl+Scroll up (deltaY < 0) zooms in, prevents default, and skips xterm's own wheel handling", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		const event = new WheelEvent("wheel", { ctrlKey: true, deltaY: -100, cancelable: true });
		const handled = wheelEventHandler!(event);

		expect(termInstance.options.fontSize).toBe(14);
		expect(event.defaultPrevented).toBe(true);
		expect(handled).toBe(false); // false = xterm must NOT also process this wheel event
	});

	it("Ctrl+Scroll down (deltaY > 0) zooms out", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		wheelEventHandler!(new WheelEvent("wheel", { ctrlKey: true, deltaY: 100, cancelable: true }));

		expect(termInstance.options.fontSize).toBe(12);
	});

	it("a plain scroll (no Ctrl) does not zoom, does not preventDefault, and lets xterm handle it normally", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		const event = new WheelEvent("wheel", { ctrlKey: false, deltaY: -100, cancelable: true });
		const handled = wheelEventHandler!(event);

		expect(termInstance.options.fontSize).toBeUndefined();
		expect(event.defaultPrevented).toBe(false);
		expect(handled).toBe(true); // true = xterm proceeds with its own default (scrollback/arrow-key) handling
	});
});

describe("TerminalPane — background/foreground resize gating (regression: switching tabs quickly flashed a mis-sized/blank terminal, because backgrounding a tab collapsed its container to 0x0 and the ResizeObserver fired for that collapse just like any other resize, shrinking the xterm.js buffer and the backend PTY toward 0 before it had to be resized straight back up when the tab was reactivated)", () => {
	it("does not refit or resize the backend when a resize notification fires while the pane is inactive (backgrounded)", async () => {
		render(TerminalPane, { sessionId: "s1", focused: false, active: false, onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		fitMock.mockClear();
		resizeTerminalMock.mockClear();

		// Simulates TerminalArea.svelte's container collapsing to 0x0 when its
		// tab is backgrounded (`.tab-tree { display: none }`) — the browser's
		// ResizeObserver fires for that collapse exactly like any other size
		// change.
		expect(resizeObserverCallback).toBeDefined();
		resizeObserverCallback!();

		expect(fitMock).not.toHaveBeenCalled();
		expect(resizeTerminalMock).not.toHaveBeenCalled();
	});

	it("refits and resizes the backend once the pane becomes active again", async () => {
		const { rerender } = render(TerminalPane, {
			sessionId: "s1",
			focused: false,
			active: false,
			onFocus: vi.fn(),
			onExit: vi.fn(),
		});
		await vi.runAllTimersAsync();
		fitMock.mockClear();
		resizeTerminalMock.mockClear();

		await rerender({ sessionId: "s1", focused: false, active: true, onFocus: vi.fn(), onExit: vi.fn() });

		// The real display:none -> flex flip fires a genuine ResizeObserver
		// notification (0x0 -> real size) right as the tab is foregrounded —
		// simulated here since jsdom has no layout engine to produce it itself.
		resizeObserverCallback!();

		expect(fitMock).toHaveBeenCalledOnce();
		expect(resizeTerminalMock).toHaveBeenCalledWith("s1", 24, 80);
	});
});

describe("TerminalPane — repaint on reactivation (regression: switching tabs away and back left a backgrounded split's non-focused pane blank, only repainting once clicked — reportResize's fit() is a no-op when the container's size didn't actually change, which is the common case for a tab regaining visibility, so the only thing that happened to repaint the *focused* pane was term.focus() incidentally forcing a fresh render frame; a pane that wasn't focused never got that side effect)", () => {
	it("forces a full repaint when a backgrounded pane's tab becomes active again, even though this pane isn't the focused one", async () => {
		const { rerender } = render(TerminalPane, {
			sessionId: "s1",
			focused: false,
			active: false,
			onFocus: vi.fn(),
			onExit: vi.fn(),
		});
		await vi.runAllTimersAsync();
		refreshMock.mockClear();

		await rerender({ sessionId: "s1", focused: false, active: true, onFocus: vi.fn(), onExit: vi.fn() });

		expect(refreshMock).toHaveBeenCalledWith(0, termInstance.rows - 1);
	});

	it("does not force a repaint just from being backgrounded (active stays false)", async () => {
		render(TerminalPane, { sessionId: "s1", focused: false, active: false, onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();

		expect(refreshMock).not.toHaveBeenCalled();
	});
});

describe("TerminalPane — Ctrl+left-click opens a detected terminal link", () => {
	function click(overrides: Partial<MouseEvent> = {}): MouseEvent {
		return { ctrlKey: true, button: 0, ...overrides } as MouseEvent;
	}

	it("registers a WebLinksAddon so URLs printed to the terminal are detected", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		expect(webLinksHandler).toBeDefined();
	});

	it("opens the link via the opener plugin on Ctrl+left-click", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		webLinksHandler!(click(), "https://example.com");

		expect(openUrlMock).toHaveBeenCalledWith("https://example.com");
	});

	it("does not open the link on a plain click (no Ctrl) — xterm.js itself does no modifier gating, so a bare click must still just click the terminal", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		webLinksHandler!(click({ ctrlKey: false }), "https://example.com");

		expect(openUrlMock).not.toHaveBeenCalled();
	});

	it("does not open the link on Ctrl + a non-left button", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });

		webLinksHandler!(click({ button: 2 }), "https://example.com");

		expect(openUrlMock).not.toHaveBeenCalled();
	});
});

describe("TerminalPane — shell exit (regression: the pane used to stay open forever after the shell process exited on its own, e.g. the user typing `exit`, since nothing ever told the frontend it had happened)", () => {
	function exitCallback(): () => void {
		const call = listenMock.mock.calls.find(([name]) => name === "pty://exit/s1");
		if (!call) throw new Error("expected a listen() call for pty://exit/s1");
		return call[1] as () => void;
	}

	it("calls onExit when the backend's pty://exit event for this session fires", () => {
		const onExit = vi.fn();
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit });

		exitCallback()();

		expect(onExit).toHaveBeenCalledOnce();
	});

	it("does not call onExit just from mounting (only the real event triggers it)", () => {
		const onExit = vi.fn();
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit });

		expect(onExit).not.toHaveBeenCalled();
	});
});

describe("TerminalPane — refit when a full-screen TUI enters/leaves the alternate screen (debugger session 2026-09-25: FitAddon reserved 14px for a scrollbar the TUI doesn't have, leaving a wide band of pane colour beside it)", () => {
	it("subscribes to buffer changes when the terminal is created", () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		expect(termInstance.buffer.onBufferChange).toHaveBeenCalledOnce();
	});

	it("refits and reports the new size to the backend when the buffer flips to the alternate screen", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync(); // settle the initial fit
		resizeTerminalMock.mockClear();
		fitMock.mockClear();

		termInstance.buffer.active.type = "alternate";
		onBufferChangeCallback!();
		await vi.runAllTimersAsync();

		// On the alternate buffer `fitTerminal` takes the addon's proposal and
		// resizes the grid itself (measurement is null under jsdom, so it falls
		// back to the addon's own fit()) — either way a refit ran and the PTY
		// was told the resulting size.
		expect(fitMock.mock.calls.length + termInstance.resize.mock.calls.length).toBeGreaterThan(0);
		expect(resizeTerminalMock).toHaveBeenCalledWith("s1", 24, 80);
	});

	it("does not refit on a buffer change while its tab is backgrounded (display:none must not resize the PTY)", async () => {
		const { rerender } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn(), active: true });
		await vi.runAllTimersAsync();
		await rerender({ sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn(), active: false });
		resizeTerminalMock.mockClear();

		onBufferChangeCallback!();
		await vi.runAllTimersAsync();

		expect(resizeTerminalMock).not.toHaveBeenCalled();
	});
});

describe("TerminalPane — padding follows the active screen (design v3.4: 4px inset on the normal screen, 0 while a TUI is on the alternate screen)", () => {
	it("starts without the alt-screen class on the normal screen", async () => {
		const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		expect(container.querySelector(".pane")!.classList.contains("alt-screen")).toBe(false);
	});

	it("adds the class when a TUI switches to the alternate screen, and removes it when it quits", async () => {
		const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		const pane = container.querySelector(".pane")!;

		termInstance.buffer.active.type = "alternate";
		onBufferChangeCallback!();
		await vi.runAllTimersAsync();
		expect(pane.classList.contains("alt-screen")).toBe(true);

		termInstance.buffer.active.type = "normal";
		onBufferChangeCallback!();
		await vi.runAllTimersAsync();
		expect(pane.classList.contains("alt-screen")).toBe(false);
	});

	it("reflects the alternate screen immediately on a remount (a split while a TUI is running)", async () => {
		termInstance.buffer.active.type = "alternate";
		const { container } = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		expect(container.querySelector(".pane")!.classList.contains("alt-screen")).toBe(true);
	});
});

describe("TerminalPane — attach after the listeners exist (debugger session 2026-09-25: PTY output emitted before the frontend's listen() registered was dropped; the backend now holds it until attach_terminal)", () => {
	const flush = async () => {
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	};

	it("calls attachTerminal once, only after BOTH the output and the exit listener are registered", async () => {
		const pending: Array<(fn: () => void) => void> = [];
		listenMock.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));

		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await flush();
		expect(attachTerminalMock).not.toHaveBeenCalled();

		expect(pending).toHaveLength(2); // pty://output/s1 and pty://exit/s1
		pending[0](() => {});
		await flush();
		expect(attachTerminalMock).not.toHaveBeenCalled(); // one listener isn't enough

		pending[1](() => {});
		await flush();
		expect(attachTerminalMock).toHaveBeenCalledTimes(1);
		expect(attachTerminalMock).toHaveBeenCalledWith("s1");
	});

	it("registers the output listener for this session before attaching", async () => {
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await flush();
		const names = listenMock.mock.calls.map(([name]) => name);
		expect(names).toContain("pty://output/s1");
		expect(names).toContain("pty://exit/s1");
		expect(attachTerminalMock).toHaveBeenCalledWith("s1");
	});

	it("does not attach again when the same session's pane is remounted (the backend gate is per session and already open)", async () => {
		const first = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await flush();
		first.unmount();
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await flush();
		expect(attachTerminalMock).toHaveBeenCalledTimes(1);
	});

	it("survives a failed attach (logged; the backend opens the gate by itself after its timeout)", async () => {
		attachTerminalMock.mockRejectedValue(new Error("ipc down"));
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn() });
		await vi.runAllTimersAsync();
		expect(attachTerminalMock).toHaveBeenCalledWith("s1");
		expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("attachTerminal(s1) failed"), expect.anything());
		errorSpy.mockRestore();
	});
});

describe("TerminalPane — FR-20: find in terminal (terminal.find)", () => {
	const props = { sessionId: "s1", focused: true, onFocus: () => {}, onExit: () => {} };
	const findField = () => screen.queryByRole("textbox", { name: "Find in terminal" }) as HTMLInputElement | null;

	async function pressFind() {
		const event = new KeyboardEvent("keydown", { code: "KeyF", ctrlKey: true, altKey: true, cancelable: true });
		const passedToShell = keyEventHandler!(event);
		await vi.advanceTimersByTimeAsync(0);
		return { event, passedToShell };
	}

	it("Ctrl+Alt+F opens the bar with the field focused, and never reaches the shell", async () => {
		render(TerminalPane, props);
		expect(findField()).toBeNull();
		const { event, passedToShell } = await pressFind();
		expect(passedToShell).toBe(false);
		expect(event.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(findField());
	});

	it("respects a rebound combo", async () => {
		settingsStore.keybindings = { ...DEFAULT_KEYBINDINGS, "terminal.find": "Ctrl+Alt+G" };
		render(TerminalPane, props);
		expect((await pressFind()).passedToShell).toBe(true);
		expect(findField()).toBeNull();
	});

	it("searches from the newest output upward as the user types, ignoring case", async () => {
		render(TerminalPane, props);
		await pressFind();
		await fireEvent.input(findField()!, { target: { value: "err" } });
		expect(findPreviousMock).toHaveBeenLastCalledWith("err", expect.objectContaining({ caseSensitive: false }));
		searchResultsCallback!({ resultIndex: 2, resultCount: 3 });
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByRole("status").textContent).toBe("3/3");
	});

	it("Shift+Enter steps to the next match", async () => {
		render(TerminalPane, props);
		await pressFind();
		await fireEvent.input(findField()!, { target: { value: "err" } });
		await fireEvent.keyDown(findField()!, { key: "Enter", shiftKey: true });
		expect(findNextMock).toHaveBeenCalledWith("err", expect.anything());
	});

	it("Match case searches again, case-sensitively", async () => {
		render(TerminalPane, props);
		await pressFind();
		await fireEvent.input(findField()!, { target: { value: "Err" } });
		await fireEvent.click(screen.getByRole("button", { name: "Match case" }));
		expect(findPreviousMock).toHaveBeenLastCalledWith("Err", expect.objectContaining({ caseSensitive: true }));
	});

	it("emptying the field clears highlights and the count", async () => {
		render(TerminalPane, props);
		await pressFind();
		await fireEvent.input(findField()!, { target: { value: "err" } });
		searchResultsCallback!({ resultIndex: 0, resultCount: 3 });
		await fireEvent.input(findField()!, { target: { value: "" } });
		expect(clearDecorationsMock).toHaveBeenCalled();
		expect(screen.getByRole("status").textContent).toBe("");
	});

	it("starts from a single-line selection, but not a multi-line one", async () => {
		getSelectionMock.mockReturnValue("ENOENT");
		const { unmount } = render(TerminalPane, props);
		await pressFind();
		expect(findField()!.value).toBe("ENOENT");
		expect(findPreviousMock).toHaveBeenCalledWith("ENOENT", expect.anything());
		unmount();

		getSelectionMock.mockReturnValue("a\nb");
		render(TerminalPane, props);
		await pressFind();
		expect(findField()!.value).toBe("");
	});

	it("Escape closes the bar, removes the highlights and returns focus to the terminal", async () => {
		render(TerminalPane, props);
		await pressFind();
		termInstance.focus.mockClear();
		await fireEvent.keyDown(findField()!, { key: "Escape" });
		expect(findField()).toBeNull();
		expect(searchDisposeMock).toHaveBeenCalledTimes(1);
		expect(termInstance.focus).toHaveBeenCalled();
	});

	it("removes the highlights when the pane is remounted with the bar open", async () => {
		const { unmount } = render(TerminalPane, props);
		await pressFind();
		unmount();
		expect(searchDisposeMock).toHaveBeenCalledTimes(1);
	});

	it("clicking into the bar of an unfocused pane does not send focus to the terminal", async () => {
		const { rerender } = render(TerminalPane, props);
		await pressFind();
		await rerender({ ...props, focused: false });
		findField()!.focus();
		termInstance.focus.mockClear();
		await rerender({ ...props, focused: true });
		expect(termInstance.focus).not.toHaveBeenCalled();
	});

	it("pressing the shortcut again only refocuses the field — it does not skip a match", async () => {
		render(TerminalPane, props);
		await pressFind();
		await fireEvent.input(findField()!, { target: { value: "err" } });
		getSelectionMock.mockReturnValue("Err"); // the current match, selected by the addon
		findPreviousMock.mockClear();
		await pressFind();
		expect(findPreviousMock).not.toHaveBeenCalled();
		expect(findField()!.value).toBe("err");
		expect(document.activeElement).toBe(findField());
	});

	it("is offered in the right-click menu", async () => {
		const { container } = render(TerminalPane, props);
		await fireEvent.contextMenu(container.querySelector(".pane")!);
		await fireEvent.click(screen.getByRole("menuitem", { name: "Find…" }));
		await vi.advanceTimersByTimeAsync(0);
		expect(document.activeElement).toBe(findField());
	});
});

describe("TerminalPane — FR-21: scrollback length", () => {
	const props = { sessionId: "s1", focused: true, onFocus: () => {}, onExit: () => {} };

	it("creates the terminal with the chosen length", () => {
		settingsStore.scrollbackLines = 20000;
		render(TerminalPane, props);
		expect(Terminal).toHaveBeenCalledWith(expect.objectContaining({ scrollback: 20000 }));
	});

	it("applies a change to a terminal that is already open", async () => {
		render(TerminalPane, props);
		settingsStore.scrollbackLines = 1000;
		await vi.advanceTimersByTimeAsync(0);
		expect(termInstance.options.scrollback).toBe(1000);
	});
});

describe("TerminalPane — FR-23: synchronized input", () => {
	const base = { focused: true, onFocus: () => {}, onExit: () => {} };

	it("sends typed input to the tab's other panes, but not the terminal's own replies", async () => {
		terminalStore.tabs = [];
		const tab = terminalStore.openTab("p", "p", "/p");
		const first = tab.focusedPaneId;
		const second = terminalStore.splitPane(tab.id, first, "row", "/p");
		terminalStore.toggleSyncInput(tab.id);
		render(TerminalPane, { ...base, sessionId: second });
		render(TerminalPane, { ...base, sessionId: first });
		await vi.runAllTimersAsync(); // opens the write queues

		userInputCallback!();
		onDataCallback!("x");
		onDataCallback!("\x1b[1;1R");
		await vi.runAllTimersAsync();

		expect(writeTerminalMock.mock.calls).toEqual([
			[first, "x"],
			[second, "x"],
			[first, "\x1b[1;1R"],
		]);
	});

	it("right-click offers the switch only when the tab has several panes", async () => {
		const onToggleSync = vi.fn();
		const { container, rerender } = render(TerminalPane, { ...base, sessionId: "s1" });
		await fireEvent.contextMenu(container.querySelector(".pane")!);
		expect(screen.queryByRole("menuitem", { name: /all panes/ })).toBeNull();
		await fireEvent.keyDown(window, { key: "Escape" });

		await rerender({ ...base, sessionId: "s1", onToggleSync });
		await fireEvent.contextMenu(container.querySelector(".pane")!);
		await fireEvent.click(screen.getByRole("menuitem", { name: "Type into all panes" }));
		expect(onToggleSync).toHaveBeenCalledOnce();

		await rerender({ ...base, sessionId: "s1", onToggleSync, synced: true });
		await fireEvent.contextMenu(container.querySelector(".pane")!);
		expect(screen.getByRole("menuitem", { name: "Stop typing into all panes" })).toBeInTheDocument();
	});
});

describe("TerminalPane — FR-24: a phone's size", () => {
	const mounted = async (props = {}) => {
		const view = render(TerminalPane, { sessionId: "s1", onFocus: vi.fn(), onExit: vi.fn(), ...props });
		await vi.runAllTimersAsync();
		fitMock.mockClear();
		termInstance.resize.mockClear();
		resizeTerminalMock.mockClear();
		return view;
	};

	afterEach(() => setPhoneSize("s1", null));

	it("takes the phone's size and keeps it when the pane itself changes", async () => {
		await mounted();
		setPhoneSize("s1", { rows: 30, cols: 45 });
		expect(termInstance.resize).toHaveBeenCalledWith(45, 30);
		expect(resizeTerminalMock).toHaveBeenCalledOnce();
		resizeObserverCallback?.();
		expect(fitMock).not.toHaveBeenCalled();
	});

	it("does so in a tab that is not on screen", async () => {
		await mounted({ active: false });
		setPhoneSize("s1", { rows: 30, cols: 45 });
		expect(termInstance.resize).toHaveBeenCalledWith(45, 30);
	});

	it("fills the pane again afterwards", async () => {
		await mounted();
		setPhoneSize("s1", { rows: 30, cols: 45 });
		setPhoneSize("s1", null);
		expect(fitMock).toHaveBeenCalledOnce();
		expect(resizeTerminalMock).toHaveBeenCalledTimes(2);
	});

	it("says why the terminal is small, and takes the size back on a click", async () => {
		await mounted();
		expect(screen.queryByRole("button", { name: /Sized for your phone/ })).toBeNull();
		setPhoneSize("s1", { rows: 30, cols: 45 });
		await vi.runAllTimersAsync();
		await fireEvent.click(screen.getByRole("button", { name: /Sized for your phone/ }));
		expect(fitMock).toHaveBeenCalledOnce();
		expect(screen.queryByRole("button", { name: /Sized for your phone/ })).toBeNull();
	});
});
