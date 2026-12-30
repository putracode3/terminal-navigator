import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import RemotePage from "./RemotePage.svelte";

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/xterm", () => ({
	Terminal: class {
		options = {};
		rows = 24;
		cols = 80;
		/** One line, "ls /tmp", and an empty one. */
		buffer = {
			active: {
				viewportY: 0,
				cursorX: 0,
				cursorY: 0,
				getLine: (y: number) => ({ isWrapped: false, getCell: (x: number) => ({ getWidth: () => 1, getChars: () => (y === 0 && "ls /tmp"[x]) || "" }) }),
			},
		};
		chosen: { x: number; y: number; length: number } | null = null;
		changed = () => {};
		select(x: number, y: number, length: number) {
			this.chosen = { x, y, length };
			this.changed();
		}
		clearSelection() {
			this.chosen = null;
			this.changed();
		}
		hasSelection() {
			return !!this.chosen;
		}
		getSelectionPosition() {
			const { x, y, length } = this.chosen ?? { x: 0, y: 0, length: 0 };
			return length ? { start: { x, y }, end: { x: x + length, y } } : undefined;
		}
		getSelection() {
			return this.chosen ? "ls /tmp".slice(this.chosen.x, this.chosen.x + this.chosen.length) : "";
		}
		onSelectionChange(changed: () => void) {
			this.changed = changed;
			return { dispose() {} };
		}
		onRender() {
			return { dispose() {} };
		}
		modes = { bracketedPasteMode: false, applicationCursorKeysMode: false };
		open(holder: HTMLElement) {
			const screen = document.createElement("div");
			screen.className = "xterm-screen";
			// 10 by 20 px for each letter.
			screen.getBoundingClientRect = () => new DOMRect(0, 0, 800, 480);
			holder.append(screen);
		}
		onWriteParsed() {
			return { dispose() {} };
		}
		scrollToBottom() {}
		dispose() {}
	},
}));

/** Node's own localStorage is in the way of jsdom's. */
const stored = new Map<string, string>();

let paired = 401;
const fetchMock = vi.fn(async (path: string, _init?: RequestInit) => ({ status: path === "/api/me" ? paired : 401, ok: false, headers: new Headers() }));

class FakeSocket {
	static OPEN = 1;
	static last: FakeSocket;
	readyState = 1;
	sent: Record<string, unknown>[] = [];
	onopen = () => {};
	onmessage = (_: { data: string }) => {};
	onclose = () => {};
	constructor() {
		FakeSocket.last = this;
	}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	close() {}
}

const orientation = Object.assign(new EventTarget(), { type: "portrait-primary" });
function turn(type: string) {
	orientation.type = type;
	orientation.dispatchEvent(new Event("change"));
}

beforeEach(() => {
	paired = 401;
	vi.stubGlobal("fetch", fetchMock);
	vi.stubGlobal("WebSocket", FakeSocket);
	stored.clear();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => void stored.set(key, value),
	});
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	orientation.type = "portrait-primary";
	Object.defineProperty(window.screen, "orientation", { value: orientation, configurable: true });
	// jsdom has no dialogs.
	const proto = HTMLDialogElement.prototype;
	proto.show = proto.showModal = function () {
		this.setAttribute("open", "");
	};
	proto.close = function () {
		this.removeAttribute("open");
	};
});

afterEach(() => {
	vi.unstubAllGlobals();
	fetchMock.mockClear();
});

it("uses a code scanned while the page is already open, and takes it out of the address", async () => {
	render(RemotePage);
	await screen.findByText("This phone is not connected yet");

	location.hash = "#pair=secret";
	await screen.findByText("Not connected");
	expect(fetchMock.mock.calls.find(([path]) => path === "/api/pair")?.[1]?.body).toBe('{"secret":"secret"}');
	expect(location.hash).toBe("");
});

describe("the terminals (FR-29)", () => {
	const pane = (session: string, status?: string) => ({ session, folder: session, status });
	const shop = { id: "1", name: "Shop", project: "p1", root: { direction: "row", sizes: [1, 1], children: [pane("web"), pane("api", "blocked")] } };
	const docs = { id: "2", name: "Docs", project: "p2", root: pane("docs", "done") };
	const projects = [
		{ id: "p1", name: "Shop" },
		{ id: "p2", name: "Docs" },
		{ id: "p3", name: "Blog", folder: "Private" },
	];
	const says = (tabs: object[]) => FakeSocket.last.onmessage({ data: JSON.stringify({ type: "workspace", tabs, projects }) });
	const button = (name: string | RegExp) => screen.getByRole("button", { name });
	const place = (session: string) => screen.getByRole("button", { name: new RegExp(`^${session}`) }).closest<HTMLElement>(".place")!;
	const sent = (type: string) => FakeSocket.last.sent.filter((m) => m.type === type);

	async function connected() {
		paired = 204;
		render(RemotePage);
		await waitFor(() => expect(FakeSocket.last?.onopen).toBeDefined());
		await waitFor(() => {
			FakeSocket.last.onopen();
			says([shop, docs]);
			expect(screen.getByText("Not open")).toBeInTheDocument();
		});
	}

	beforeEach(() => {
		FakeSocket.last = undefined as unknown as FakeSocket;
	});

	it("stacks the panes upright, and shows them as on the desktop on its side", async () => {
		await connected();
		await fireEvent.click(button(/^1\. web/));
		expect([place("1. web").style.width, place("1. web").style.height]).toEqual(["100%", "60%"]);
		turn("landscape-primary");
		await waitFor(() => expect([place("1. web").style.width, place("1. web").style.height]).toEqual(["50%", "100%"]));
		expect(sent("view").at(-1)).toEqual({ type: "view", sessions: ["web", "api"] });
	});

	describe("in a column that scrolls", () => {
		const three = { ...shop, root: { direction: "column", sizes: [1, 1, 1], children: [pane("web"), pane("api"), pane("db", "blocked")] } };
		const area = () => document.querySelector<HTMLElement>(".area")!;
		/** jsdom has no layout: 500px high, wherever it is scrolled to. */
		beforeEach(() => {
			vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500);
		});
		afterEach(() => {
			vi.restoreAllMocks();
		});

		async function opened(name: RegExp) {
			await connected();
			says([three, docs]);
			await fireEvent.click(await screen.findByRole("button", { name }));
		}

		it("begins at the pane chosen in the list", async () => {
			await opened(/^2\. api/);
			await waitFor(() => expect(area().scrollTop).toBe(300));
		});

		it("says that a pane below the screen needs the user, until it is scrolled to", async () => {
			await opened(/^1\. web/);
			expect(button("Terminals, one needs you")).toBeInTheDocument();
			area().scrollTop = 400;
			await fireEvent.scroll(area());
			expect(button("Terminals")).toBeInTheDocument();
		});

		it("gives the pane typed into the whole height, and goes back to it when something is typed", async () => {
			await opened(/^2\. api/);
			await fireEvent.click(button("Type"));
			expect(place("2. api").style.height).toBe("100%");
			await waitFor(() => expect(area().scrollTop).toBe(500));
			area().scrollTop = 0;
			await fireEvent.scroll(area());
			await fireEvent.click(button("Tab"));
			expect(area().scrollTop).toBe(500);
			expect(sent("input").at(-1)).toMatchObject({ session: "api" });
		});

		it("goes to a pane chosen in the drawer even if it was the chosen one already", async () => {
			await opened(/^2\. api/);
			await waitFor(() => expect(area().scrollTop).toBe(300));
			area().scrollTop = 0;
			await fireEvent.scroll(area());
			await fireEvent.click(button(/^Terminals/));
			await fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^2\. api/ }));
			await waitFor(() => expect(area().scrollTop).toBe(300));
		});

		it("puts all panes on the screen on request, also while typing, and scrolls again after", async () => {
			await opened(/^2\. api/);
			const toggle = () => button("Fit all panes on the screen");
			expect(toggle()).toHaveAttribute("aria-pressed", "false");
			await fireEvent.click(toggle());
			expect(toggle()).toHaveAttribute("aria-pressed", "true");
			expect(area()).not.toHaveClass("scrolls");
			const places = () => ["1. web", "2. api", "3. db"].map((s) => [place(s).style.top, place(s).style.height].map(parseFloat));
			const thirds = [0, 1, 2].map((i) => [expect.closeTo((i * 100) / 3, 2), expect.closeTo(100 / 3, 2)]);
			expect(places()).toEqual(thirds);
			// The one that waits can be seen now.
			expect(button("Terminals")).toBeInTheDocument();
			await fireEvent.click(button("Type"));
			expect(places()).toEqual(thirds);
			await fireEvent.click(button("Type"));
			area().scrollTop = 0;
			await fireEvent.click(toggle());
			expect(places()).toEqual([[0, 60], [60, 60], [120, 60]]);
			await waitFor(() => expect(area().scrollTop).toBe(300));
		});

		it("remembers that choice on this phone", async () => {
			stored.set("remote.compactPanes", "1");
			await opened(/^1\. web/);
			expect(area()).not.toHaveClass("scrolls");
			await fireEvent.click(button("Fit all panes on the screen"));
			expect(stored.get("remote.compactPanes")).toBe("0");
		});

		it("works where the browser stores nothing", async () => {
			const refuse = () => {
				throw new Error("denied");
			};
			vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse });
			await opened(/^1\. web/);
			await fireEvent.click(button("Fit all panes on the screen"));
			expect(area()).not.toHaveClass("scrolls");
		});

		it("offers the choice only where it changes something", async () => {
			await opened(/^1\. web/);
			const toggle = () => screen.queryByRole("button", { name: "Fit all panes on the screen" });
			await fireEvent.click(button("Show only 1. web"));
			expect(toggle()).toBeNull();
			await fireEvent.click(button("Show all panes"));
			expect(toggle()).not.toBeNull();
			turn("landscape-primary");
			await waitFor(() => expect(toggle()).toBeNull());
			turn("portrait-primary");
			await waitFor(() => expect(toggle()).not.toBeNull());
			await fireEvent.click(button(/^Terminals/));
			await fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^docs/ }));
			expect(toggle()).toBeNull();
		});

		it("does not scroll on its side", async () => {
			await opened(/^2\. api/);
			expect(area()).toHaveClass("scrolls");
			turn("landscape-primary");
			await waitFor(() => expect(area()).not.toHaveClass("scrolls"));
		});
	});

	it("keeps the split when a pane is tapped or typed into, and enlarges only on request", async () => {
		await connected();
		await fireEvent.click(button(/^1\. web/));
		await fireEvent.click(button(/^2\. api/));
		await fireEvent.click(button("Type"));
		const hidden = () => document.querySelectorAll(".place.hidden").length;
		expect(hidden()).toBe(0);
		expect(button(/^2\. api/)).toHaveAttribute("aria-current", "true");
		await fireEvent.click(button("Show only 1. web"));
		expect(hidden()).toBe(1);
		expect(screen.getByRole("heading", { name: "1. web" })).toBeInTheDocument();
		// It was asked for, so turning the phone keeps it.
		turn("landscape-primary");
		await waitFor(() => expect(screen.getByText("Type for 1. web")).toBeInTheDocument());
		expect(hidden()).toBe(1);
		await fireEvent.click(button("Show all panes"));
		expect(hidden()).toBe(0);
		// Nothing was loaded again for it.
		expect(sent("view")).toHaveLength(1);
	});

	it("goes to another terminal through the drawer, which shows where one waits", async () => {
		await connected();
		await fireEvent.click(button(/^docs/));
		await fireEvent.click(button("Terminals, one needs you"));
		const drawer = within(screen.getByRole("dialog"));
		expect(drawer.getByRole("button", { name: "docs" })).toHaveAttribute("aria-current", "true");
		await fireEvent.click(drawer.getByRole("button", { name: /^2\. api/ }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(button(/^2\. api/)).toHaveAttribute("aria-current", "true");
		expect(document.querySelectorAll(".place.hidden")).toHaveLength(0);
		await waitFor(() => expect(sent("view").at(-1)).toEqual({ type: "view", sessions: ["web", "api"] }));
	});

	it("drops done once that terminal was opened", async () => {
		await connected();
		await fireEvent.click(button(/^docs done/));
		await fireEvent.click(button("Terminals, one needs you"));
		expect(screen.getByRole("dialog")).not.toHaveTextContent("done");
	});

	it("opens a project only with Type on, and then shows it", async () => {
		await connected();
		expect(button(/^Blog/)).toBeDisabled();
		await fireEvent.click(button("Type"));
		await fireEvent.click(button(/^Blog/));
		expect(sent("start")).toEqual([{ type: "start", project: "p3" }]);
		expect(screen.getByText("Opening…")).toBeInTheDocument();
		says([shop, docs, { id: "3", name: "Blog", project: "p3", root: pane("blog") }]);
		await screen.findByRole("heading", { name: "Blog" });
	});

	it("stops typing when the pane typed into is closed on the computer", async () => {
		await connected();
		await fireEvent.click(button(/^2\. api/));
		await fireEvent.click(button("Type"));
		await fireEvent.click(button("Tab"));
		expect(sent("input")).toEqual([{ type: "input", session: "api", data: "\t" }]);
		says([{ ...shop, root: pane("web") }, docs]);
		await waitFor(() => expect(sent("lock")).toHaveLength(1));
		says([docs]);
		await screen.findByText(/was closed on the computer/);
	});

	it("adds a pane from a pane's caption while Type is on, and shows it in the split", async () => {
		await connected();
		await fireEvent.click(button(/^2\. api/));
		expect(screen.queryByRole("button", { name: /^New pane/ })).toBeNull();
		await fireEvent.click(button("Type"));
		await fireEvent.click(button("Show only 2. api"));
		(document.activeElement as HTMLElement).blur();
		await fireEvent.click(button("New pane beside 2. api"));
		expect(sent("split")).toEqual([{ type: "split", session: "api" }]);
		expect(button("New pane beside 2. api")).toBeDisabled();
		// So that the phone's keyboard is there for the new pane.
		expect(document.activeElement?.tagName).toBe("TEXTAREA");
		says([{ ...shop, root: { direction: "row", sizes: [1, 1, 1], children: [pane("web"), pane("api"), pane("new")] } }, docs]);
		await waitFor(() => expect(button(/^3\. new/)).toHaveAttribute("aria-current", "true"));
		expect(document.querySelectorAll(".place.hidden")).toHaveLength(0);
		expect(sent("lock")).toHaveLength(0);
	});

	it("offers both for a pane that is alone too", async () => {
		await connected();
		await fireEvent.click(button(/^docs/));
		await fireEvent.click(button("Type"));
		expect(button("New pane beside docs")).toBeEnabled();
		expect(button("Close docs")).toBeEnabled();
		expect(screen.queryByRole("button", { name: /^Show only/ })).toBeNull();
	});

	it("closes a pane only after asking, and goes on typing in the others", async () => {
		await connected();
		await fireEvent.click(button(/^2\. api/));
		await fireEvent.click(button("Type"));
		await fireEvent.click(button("Close 2. api"));
		await fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Keep open" }));
		expect(sent("close")).toEqual([]);
		await fireEvent.click(button("Close 2. api"));
		await fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Close pane" }));
		expect(sent("close")).toEqual([{ type: "close", session: "api" }]);
		says([{ ...shop, root: pane("web") }, docs]);
		await waitFor(() => expect(button("Close web")).toBeInTheDocument());
		expect(sent("lock")).toHaveLength(0);
	});

	it("closes a session from the list only with Type on and after asking", async () => {
		await connected();
		expect(screen.queryByRole("button", { name: "Close session Shop" })).toBeNull();
		await fireEvent.click(button("Type"));
		await fireEvent.click(button("Close session Shop"));
		expect(screen.getByRole("alertdialog", { name: "Close Shop?" })).toHaveTextContent("Its 2 terminals are closed");
		await fireEvent.click(button("Keep open"));
		expect(sent("closetab")).toEqual([]);
		await fireEvent.click(button("Close session Shop"));
		await fireEvent.click(button("Close session"));
		expect(sent("closetab")).toEqual([{ type: "closetab", tab: "1" }]);
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	it("goes back to the list without a surprise after closing the session on screen", async () => {
		await connected();
		await fireEvent.click(button(/^1\. web/));
		await fireEvent.click(button("Type"));
		await fireEvent.click(button(/^Terminals/));
		await fireEvent.click(button("Close session Shop"));
		await fireEvent.click(button("Close session"));
		says([docs]);
		await waitFor(() => expect(button(/^docs/)).toBeInTheDocument());
		expect(screen.queryByText(/was closed on the computer/)).toBeNull();
	});

	it("goes back to the list without a surprise after closing the last pane", async () => {
		await connected();
		await fireEvent.click(button(/^docs/));
		await fireEvent.click(button("Type"));
		await fireEvent.click(button("Close docs"));
		await fireEvent.click(button("Close pane"));
		says([shop]);
		await screen.findByText("Not open");
		expect(screen.queryByText(/was closed on the computer/)).toBeNull();
	});

	describe("copying and pasting (FR-31)", () => {
		const clipboard = { writeText: vi.fn(async (_: string) => {}), readText: vi.fn(async () => "a\nb") };
		beforeEach(() => {
			vi.clearAllMocks();
			Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
			vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 390, 480));
		});
		afterEach(() => void vi.restoreAllMocks());

		async function rest(clientX: number, clientY: number) {
			const scroller = document.querySelector(".only .scroller")!;
			await fireEvent.touchStart(scroller, { touches: [{ clientX, clientY }] });
			await new Promise((done) => setTimeout(done, 550));
			await fireEvent.touchEnd(scroller, { touches: [] });
			await fireEvent.click(scroller);
			return scroller;
		}

		it("copies the word a finger rests on, without Type", async () => {
			await connected();
			await fireEvent.click(button(/^docs/));
			await rest(45, 10);
			expect(screen.queryByRole("button", { name: "Paste" })).toBeNull();
			expect(document.querySelectorAll(".handle:not(.away)")).toHaveLength(2);
			expect(document.querySelector(".handle.start")).toHaveClass("left");
			await fireEvent.click(button("Copy"));
			expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith("/tmp");
			await screen.findByText("Copied");
			await waitFor(() => expect(screen.queryByText("Copied")).toBeNull(), { timeout: 2000 });
		});

		it("puts the choice away with a tap", async () => {
			await connected();
			await fireEvent.click(button(/^docs/));
			const scroller = await rest(5, 10);
			// To the left of the first column it could not be held.
			expect(document.querySelector(".handle.start")).not.toHaveClass("left");
			expect(button("Copy")).toBeInTheDocument();
			await fireEvent.touchStart(scroller, { touches: [{ clientX: 5, clientY: 10 }] });
			await fireEvent.touchEnd(scroller, { touches: [] });
			await fireEvent.click(scroller);
			expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
		});

		it("pastes where there is no text, only with Type on", async () => {
			await connected();
			await fireEvent.click(button(/^docs/));
			await rest(45, 200);
			expect(screen.queryByRole("toolbar", { name: "Chosen text" })).toBeNull();
			await fireEvent.click(button("Type"));
			await rest(45, 200);
			expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
			await fireEvent.click(button("Paste"));
			await waitFor(() => expect(sent("input")).toEqual([{ type: "input", session: "docs", data: "a\rb" }]));
			expect(screen.queryByRole("button", { name: "Paste" })).toBeNull();
		});

		it("says so when the browser does not allow it", async () => {
			clipboard.readText.mockRejectedValueOnce(new Error("denied"));
			await connected();
			await fireEvent.click(button(/^docs/));
			await fireEvent.click(button("Type"));
			await rest(45, 200);
			await fireEvent.click(button("Paste"));
			await screen.findByText(/Allow this page to read the clipboard/);
			expect(sent("input")).toEqual([]);
		});
	});

	describe("files (FR-30)", () => {
		const entry = (name: string, folder = false, size = 5) => ({ name, folder, size, modified: 0 });
		/** Answers the newest request of this type. */
		const answer = async (type: string, message: object) => {
			await waitFor(() => expect(sent(type).at(-1)?.request).toBeDefined());
			const { request } = sent(type).at(-1)!;
			FakeSocket.last.onmessage({ data: JSON.stringify({ ...message, request }) });
		};
		const shows = (path: string, entries: object[], more = 0) =>
			answer("browse", { type: "folder", path, parent: path.slice(0, path.lastIndexOf("/")) || null, entries, more });

		async function opened(name = "Files") {
			await connected();
			await fireEvent.click(button(name));
		}

		it("shows nothing until Type is on, and nothing after it locks", async () => {
			await opened();
			expect(sent("browse")).toEqual([]);
			await fireEvent.click(within(screen.getByRole("dialog", { name: "Files" })).getByRole("button", { name: "Type" }));
			await shows("/home/me", [entry("code", true), entry("a.txt")]);
			expect(sent("browse")).toEqual([expect.objectContaining({ place: "home", hidden: false })]);
			await waitFor(() => expect(button(/^a\.txt/)).toHaveTextContent("5 B"));
			FakeSocket.last.onmessage({ data: '{"type":"typing","on":false}' });
			await waitFor(() => expect(screen.queryByText("a.txt")).toBeNull());
			expect(screen.queryByText("/home/me")).toBeNull();
		});

		it("begins where a terminal is, goes into folders and up again", async () => {
			await connected();
			await fireEvent.click(button("Type"));
			await fireEvent.click(button("Files of Shop"));
			await shows("/home/me", [entry("code", true)], 3);
			expect(sent("browse")[0].place).toEqual({ pane: "web" });
			await screen.findByText("3 more are not shown.");
			await fireEvent.click(button(/^code/));
			expect(sent("browse")[1].place).toEqual({ folder: "/home/me/code" });
			await shows("/home/me/code", []);
			await screen.findByText("This folder is empty.");
			await fireEvent.click(button("Folder above"));
			expect(sent("browse")[2].place).toEqual({ folder: "/home/me" });
			await answer("browse", { type: "failed", reason: "denied" });
			expect(await screen.findByRole("alert")).toHaveTextContent("Your computer does not allow this.");
			await fireEvent.click(button("Show hidden files"));
			expect(sent("browse")[3]).toMatchObject({ place: { folder: "/home/me" }, hidden: true });
			expect(sent("browse")).toHaveLength(4);
		});

		it("shows an image before it is downloaded", async () => {
			const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
			await connected();
			await fireEvent.click(button("Type"));
			await fireEvent.click(button("Files"));
			await shows("/", [entry("cat.png"), entry("notes.txt")]);
			await fireEvent.click(await screen.findByRole("button", { name: /^cat\.png/ }));
			expect(sent("download")[0].path).toBe("/cat.png");
			await answer("download", { type: "ticket", ticket: "t1" });
			expect(await screen.findByRole("img")).toHaveAttribute("src", "/api/download/t1");
			await fireEvent.click(button("Download"));
			expect(sent("download")).toHaveLength(2);
			await answer("download", { type: "ticket", ticket: "t2" });
			await waitFor(() => expect(clicked).toHaveBeenCalledOnce());
			expect((clicked.mock.contexts[0] as HTMLAnchorElement).getAttribute("href")).toBe("/api/download/t2");
			await fireEvent.click(button("Back to the folder"));
			await fireEvent.click(button(/^notes\.txt/));
			expect(sent("download")).toHaveLength(2);
			clicked.mockRestore();
		});

		it("lets the queue wait for Type instead of failing", async () => {
			await connected();
			await fireEvent.click(button("Type"));
			await fireEvent.click(button("Files"));
			await shows("/home/me", []);
			await waitFor(() => expect(button("Upload")).toBeEnabled());
			const files = ["a.txt", "b.txt"].map((name) => new File(["1"], name));
			await fireEvent.change(screen.getByLabelText("Files to upload"), { target: { files } });
			FakeSocket.last.onmessage({ data: '{"type":"typing","on":false}' });
			await waitFor(() => expect(screen.getAllByText("Waits for Type")).toHaveLength(2));
			expect(sent("upload")).toHaveLength(1);
			await fireEvent.click(within(screen.getByRole("dialog", { name: "Files" })).getByRole("button", { name: "Type" }));
			await waitFor(() => expect(sent("upload").map(({ name }) => name)).toEqual(["a.txt", "a.txt"]));
		});

		it("uploads files one after the other and says what became of each", async () => {
			const requests: FakeRequest[] = [];
			class FakeRequest {
				upload = { onprogress: (_: object) => {} };
				status = 0;
				responseText = "";
				url = "";
				body: unknown;
				onload = () => {};
				onerror = () => {};
				onabort = () => {};
				open(_: string, url: string) {
					this.url = url;
				}
				send(body: unknown) {
					this.body = body;
					requests.push(this);
				}
				abort() {
					this.onabort();
				}
				ends(status: number, text = "") {
					Object.assign(this, { status, responseText: text });
					this.onload();
				}
			}
			vi.stubGlobal("XMLHttpRequest", FakeRequest);
			await connected();
			await fireEvent.click(button("Type"));
			await fireEvent.click(button("Files"));
			await shows("/home/me", []);
			const files = ["a.txt", "b.txt", "c.txt"].map((name) => new File(["12345"], name));
			await waitFor(() => expect(button("Upload")).toBeEnabled());
			await fireEvent.change(screen.getByLabelText("Files to upload"), { target: { files } });
			expect(sent("upload")).toEqual([expect.objectContaining({ folder: "/home/me", name: "a.txt", size: 5 })]);
			await answer("upload", { type: "ticket", ticket: "t1" });
			await waitFor(() => expect(requests).toHaveLength(1));
			expect([requests[0].url, requests[0].body]).toEqual(["/api/upload/t1", files[0]]);
			requests[0].upload.onprogress({ loaded: 3 });
			await waitFor(() => expect(screen.getByRole("progressbar", { name: "Uploading a.txt" })).toHaveAttribute("value", "3"));

			// Its name was taken, and the folder is read again.
			requests[0].ends(200, '{"name":"a (1).txt"}');
			await screen.findByText("a (1).txt");
			await waitFor(() => expect(sent("browse").map(({ auto }) => auto)).toEqual([false, true]));

			await waitFor(() => expect(sent("upload")).toHaveLength(2));
			await answer("upload", { type: "ticket", ticket: "t2" });
			await waitFor(() => expect(requests).toHaveLength(2));
			requests[1].ends(507);
			await screen.findByText("There is not enough room on your computer.");

			await waitFor(() => expect(sent("upload")).toHaveLength(3));
			await answer("upload", { type: "ticket", ticket: "t3" });
			await waitFor(() => expect(requests).toHaveLength(3));
			const abort = vi.spyOn(requests[2], "abort");
			await fireEvent.click(button("Cancel c.txt"));
			expect(abort).toHaveBeenCalledOnce();
			expect(screen.queryByText("c.txt")).toBeNull();

			await fireEvent.click(button("Try b.txt again"));
			await waitFor(() => expect(sent("upload")).toHaveLength(4));
			expect(sent("upload")[3].name).toBe("b.txt");
		});
	});
});
