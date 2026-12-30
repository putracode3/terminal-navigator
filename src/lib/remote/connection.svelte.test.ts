import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPENING_MS, RemoteConnection, type Screen } from "./connection.svelte";
import type { RemotePane } from "./layout";

class FakeSocket {
	static OPEN = 1;
	static all: FakeSocket[] = [];
	readyState = 0;
	sent: unknown[] = [];
	onopen?: () => void;
	onclose?: () => void;
	onmessage?: (event: { data: string }) => void;
	constructor(readonly url: string) {
		FakeSocket.all.push(this);
	}
	send(text: string) {
		this.sent.push(JSON.parse(text));
	}
	close() {
		this.onclose?.();
	}
	opens() {
		this.readyState = 1;
		this.onopen?.();
	}
	says(message: object) {
		this.onmessage?.({ data: JSON.stringify(message) });
	}
}

let page = "one";
const answers: Record<string, number> = {};
const fetchMock = vi.fn(async (path: string, _init?: RequestInit) => {
	if (!answers[path]) throw new TypeError("network");
	return { status: answers[path], ok: answers[path] < 300, headers: new Headers({ "x-page": page }) };
});
const screen = () => ({ reset: vi.fn(), write: vi.fn(), resize: vi.fn() }) satisfies Screen;
const socket = () => FakeSocket.all.at(-1)!;

const reload = vi.fn();
let connection: RemoteConnection;

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("WebSocket", FakeSocket);
	vi.stubGlobal("fetch", fetchMock);
	fetchMock.mockClear();
	FakeSocket.all = [];
	answers["/api/me"] = 204;
	answers["/api/pair"] = 204;
	page = "one";
	reload.mockClear();
	connection = new RemoteConnection(reload);
});

afterEach(() => {
	connection.stop();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("connecting", () => {
	it("hands in the scanned code and connects once allowed", async () => {
		const started = connection.start("secret");
		expect(connection.phase).toBe("asking");
		await started;
		expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({ secret: "secret" });
		socket().opens();
		expect(connection.phase).toBe("connected");
	});

	it("says so when it is not allowed", async () => {
		answers["/api/pair"] = 403;
		answers["/api/me"] = 401;
		await connection.start("secret");
		expect(connection.phase).toBe("refused");
		expect(FakeSocket.all).toHaveLength(0);
	});

	it("lets an already allowed phone in when it scans an old code", async () => {
		answers["/api/pair"] = 403;
		await connection.start("old");
		expect(FakeSocket.all).toHaveLength(1);
	});

	it("stays connected when it scans a code again", async () => {
		await connection.start(null);
		socket().opens();
		await connection.start("another");
		expect(connection.phase).toBe("connected");
		expect(FakeSocket.all).toHaveLength(1);
	});

	it("does not let an earlier retry interrupt the question", async () => {
		answers["/api/me"] = 0;
		await connection.start(null);
		fetchMock.mockImplementationOnce(() => new Promise(() => {}));
		answers["/api/me"] = 401;
		void connection.start("secret");
		await vi.advanceTimersByTimeAsync(30_000);
		expect(connection.phase).toBe("asking");
	});

	it("tells an unknown phone to scan, and does not keep trying", async () => {
		answers["/api/me"] = 401;
		await connection.start(null);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(connection.phase).toBe("unpaired");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("comes back to the same terminal after losing the connection", async () => {
		await connection.start(null);
		socket().opens();
		connection.view("a", screen());
		answers["/api/me"] = 0;
		socket().close();
		expect(connection.phase).toBe("unreachable");
		await vi.advanceTimersByTimeAsync(3000);
		expect(FakeSocket.all).toHaveLength(1);
		answers["/api/me"] = 204;
		await vi.advanceTimersByTimeAsync(10_000);
		socket().opens();
		expect(FakeSocket.all).toHaveLength(2);
		expect(socket().sent).toEqual([{ type: "view", sessions: ["a"] }]);
	});

	it("loads the page again when the computer has a newer one", async () => {
		await connection.start(null);
		socket().opens();
		socket().close();
		await vi.advanceTimersByTimeAsync(1000);
		socket().opens();
		expect(reload).not.toHaveBeenCalled();

		page = "two";
		socket().close();
		await vi.advanceTimersByTimeAsync(1000);
		expect(reload).toHaveBeenCalledOnce();
		// The old page may not understand the new app any more.
		expect(FakeSocket.all).toHaveLength(2);
	});

	it("notices on reconnecting that it was removed", async () => {
		await connection.start(null);
		socket().opens();
		answers["/api/me"] = 401;
		socket().close();
		connection.view("a", screen());
		socket().says({ type: "workspace", projects: [], tabs: [{ id: "t", name: "Home", root: { session: "a", folder: "x" } }] });
		await vi.advanceTimersByTimeAsync(1000);
		expect(connection.phase).toBe("unpaired");
		// Nothing of the computer may stay on a phone that was removed.
		expect(connection.tabs).toEqual([]);
		expect(connection.projects).toEqual([]);
	});
});

describe("looking at a terminal", () => {
	it("passes on what belongs to it and ignores the one before", async () => {
		await connection.start(null);
		socket().opens();
		const leave = connection.view("a", screen());
		await Promise.resolve();
		leave();
		const b = screen();
		connection.view("b", b);
		socket().says({ type: "snapshot", session: "a", rows: 1, cols: 1, data: "old" });
		socket().says({ type: "snapshot", session: "b", rows: 24, cols: 80, data: "screen" });
		socket().says({ type: "output", session: "b", data: "more" });
		socket().says({ type: "resized", session: "b", rows: 30, cols: 90 });
		expect(b.reset.mock.calls).toEqual([[24, 80, "screen"]]);
		expect(b.write.mock.calls).toEqual([["more"]]);
		expect(b.resize.mock.calls).toEqual([[30, 90]]);
		await Promise.resolve();
		// Coming and going in one go is asked for once.
		expect(socket().sent).toEqual([{ type: "view", sessions: ["a"] }, { type: "view", sessions: ["b"] }]);
	});

	it("says when the terminal was closed", async () => {
		await connection.start(null);
		socket().opens();
		connection.view("a", screen());
		socket().says({ type: "closed", session: "a" });
		expect(connection.notices.a).toBe("closed");
	});

	it("keeps several apart, and asks again for one of them", async () => {
		await connection.start(null);
		socket().opens();
		const [a, b] = [screen(), screen()];
		connection.view("a", a);
		connection.view("b", b);
		await Promise.resolve();
		socket().says({ type: "output", session: "b", data: "x" });
		expect(a.write).not.toHaveBeenCalled();
		expect(b.write).toHaveBeenCalledWith("x");
		socket().says({ type: "unavailable", session: "b" });
		expect(connection.notices).toEqual({ b: "unavailable" });
		connection.retry("b");
		expect(connection.notices).toEqual({});
		expect(socket().sent).toEqual([["a", "b"], ["a"], ["a", "b"]].map((sessions) => ({ type: "view", sessions })));
	});
});

describe("typing", () => {
	const connected = async () => {
		await connection.start(null);
		socket().opens();
		connection.view("a", screen());
		await Promise.resolve();
		socket().sent = [];
	};

	it("sends nothing until it is switched on", async () => {
		await connected();
		connection.input("a", "x");
		expect(socket().sent).toEqual([]);
		connection.setTyping(true);
		connection.input("a", "x");
		expect(socket().sent).toEqual([{ type: "unlock" }, { type: "input", session: "a", data: "x" }]);
		connection.setTyping(false);
		connection.input("a", "y");
		expect(socket().sent.slice(2)).toEqual([{ type: "lock" }]);
	});

	it("is off when the computer says so, and after a lost connection", async () => {
		await connected();
		connection.setTyping(true);
		socket().says({ type: "typing", on: false });
		expect(connection.typing).toBe(false);
		connection.setTyping(true);
		socket().close();
		expect(connection.typing).toBe(false);
	});

	it("cannot be switched on without a connection", () => {
		connection.setTyping(true);
		expect(connection.typing).toBe(false);
	});

	it("splits a long paste, never inside a character", async () => {
		await connected();
		connection.setTyping(true);
		const text = "a" + "😀".repeat(9000);
		connection.input("a", text);
		const parts = (socket().sent.slice(1) as { data: string }[]).map((m) => m.data);
		expect(parts.length).toBeGreaterThan(1);
		expect(parts.join("")).toBe(text);
		for (const part of parts) {
			expect(part.isWellFormed()).toBe(true);
			// The computer closes the connection at 64 KiB a message.
			expect(JSON.stringify({ type: "input", session: "a", data: "\x1b".repeat(part.length) }).length).toBeLessThan(65536);
		}
	});

	it("asks for a size only while typing, and forgets it with it", async () => {
		await connected();
		connection.fit("a", { rows: 30, cols: 45 });
		expect(connection.fitted("a")).toBe(false);
		connection.setTyping(true);
		connection.fit("a", { rows: 30, cols: 45 });
		expect(connection.fitted("a")).toBe(true);
		expect(socket().sent.slice(1)).toEqual([{ type: "fit", session: "a", size: [30, 45] }]);
		socket().says({ type: "typing", on: false });
		expect(connection.fitted("a")).toBe(false);
	});

	it("notices when the computer takes its own size back, not when sizes overlap", async () => {
		await connected();
		connection.setTyping(true);
		const resized = (rows: number, cols: number) => socket().says({ type: "resized", session: "a", rows, cols });
		connection.fit("a", { rows: 30, cols: 45 });
		connection.fit("a", { rows: 15, cols: 45 });
		resized(30, 45);
		resized(15, 45);
		resized(15, 45);
		expect(connection.fitted("a")).toBe(true);
		resized(40, 120);
		expect(connection.fitted("a")).toBe(false);
	});

	it("gives the size back on request", async () => {
		await connected();
		connection.setTyping(true);
		connection.fit("a", { rows: 30, cols: 45 });
		connection.fit("a", null);
		expect(connection.fitted("a")).toBe(false);
		expect(socket().sent.at(-1)).toEqual({ type: "fit", session: "a", size: null });
	});
});

it("no longer shows done for a terminal looked at here, until it is done again (FR-28)", async () => {
	await connection.start(null);
	socket().opens();
	const says = (status?: string) =>
		socket().says({ type: "workspace", projects: [], tabs: [{ name: "api", id: "t", root: { session: "a", folder: "api", status } }] });
	const shown = () => connection.statusOf(connection.tabs[0].root as RemotePane);

	says("done");
	expect(shown()).toBe("done");
	connection.looksAt(["a"]);
	connection.looksAt([]);
	expect(shown()).toBeUndefined();
	says("working");
	expect(shown()).toBe("working");
	says("done");
	expect(shown()).toBe("done");

	says("blocked");
	connection.looksAt(["a"]);
	connection.looksAt([]);
	expect(shown()).toBe("blocked");
	// It finishes while being looked at.
	connection.looksAt(["a"]);
	says("done");
	connection.looksAt([]);
	expect(shown()).toBeUndefined();
});

describe("opening a project (FR-29)", () => {
	const workspace = (projects: string[], open: string[]) =>
		socket().says({
			type: "workspace",
			projects: projects.map((id) => ({ id, name: id })),
			tabs: open.map((project) => ({ id: `tab-${project}`, name: project, project, root: { session: project, folder: project } })),
		});

	it("needs typing, and says when the terminal is there", async () => {
		await connection.start(null);
		socket().opens();
		workspace(["p", "q"], ["q"]);
		connection.openProject("p");
		expect(connection.opening).toBeNull();
		expect(socket().sent).toEqual([]);

		connection.onOpened = vi.fn();
		connection.setTyping(true);
		connection.openProject("p");
		expect(socket().sent.at(-1)).toEqual({ type: "start", project: "p" });
		workspace(["p", "q"], ["q"]);
		expect(connection.onOpened).not.toHaveBeenCalled();
		workspace(["p", "q"], ["q", "p"]);
		expect(connection.onOpened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "tab-p" }), null);
		expect(connection.opening).toBeNull();
	});

	it("gives up after a while", async () => {
		await connection.start(null);
		socket().opens();
		connection.setTyping(true);
		connection.openProject("p");
		await vi.advanceTimersByTimeAsync(OPENING_MS);
		expect(connection.opening).toEqual({ project: "p", failed: true });
	});
});

describe("adding and closing a pane (FR-29)", () => {
	const workspace = (...sessions: string[]) =>
		socket().says({
			type: "workspace",
			projects: [],
			tabs: [{ id: "t", name: "T", root: { direction: "row", sizes: sessions.map(() => 1), children: sessions.map((session) => ({ session, folder: "f" })) } }],
		});

	it("needs typing, and says which pane is the new one", async () => {
		await connection.start(null);
		socket().opens();
		workspace("a", "b");
		connection.splitPane("a");
		connection.closePane("a");
		expect(socket().sent).toEqual([]);

		connection.onOpened = vi.fn();
		connection.setTyping(true);
		connection.splitPane("a");
		connection.splitPane("a");
		expect(socket().sent.slice(1)).toEqual([{ type: "split", session: "a" }]);
		workspace("a", "b");
		expect(connection.onOpened).not.toHaveBeenCalled();
		workspace("a", "new", "b");
		expect(connection.onOpened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "t" }), "new");
		expect(connection.adding).toBeNull();
	});

	it("gives up after a while, and can be asked again", async () => {
		await connection.start(null);
		socket().opens();
		workspace("a");
		connection.setTyping(true);
		connection.splitPane("a");
		await vi.advanceTimersByTimeAsync(OPENING_MS);
		expect(connection.adding).toMatchObject({ session: "a", failed: true });
		connection.splitPane("a");
		expect(connection.adding).toMatchObject({ failed: false });
	});

	it("does not report as news that a pane closed from here is closed", async () => {
		await connection.start(null);
		socket().opens();
		connection.view("a", screen());
		connection.setTyping(true);
		connection.closePane("a");
		expect(socket().sent.at(-1)).toEqual({ type: "close", session: "a" });
		socket().says({ type: "closed", session: "a" });
		expect(connection.notices).toEqual({});
		expect(connection.closedHere("a")).toBe(true);
	});
});

it("gives only one terminal the phone's size", async () => {
	await connection.start(null);
	socket().opens();
	connection.setTyping(true);
	const leave = connection.view("a", screen());
	connection.view("b", screen());
	connection.fit("a", { rows: 30, cols: 45 });
	connection.fit("b", { rows: 20, cols: 45 });
	expect([connection.fitted("a"), connection.fitted("b")]).toEqual([false, true]);
	socket().says({ type: "resized", session: "a", rows: 40, cols: 120 });
	leave();
	expect(connection.fitted("b")).toBe(true);
});

describe("files (FR-30)", () => {
	beforeEach(async () => {
		await connection.start(null);
		socket().opens();
	});

	it("asks for nothing while typing is locked", async () => {
		await expect(connection.browse("home", false)).rejects.toMatchObject({ reason: "locked" });
		expect(socket().sent).toEqual([]);
	});

	it("gives each request its own answer", async () => {
		connection.setTyping(true);
		const [first, second] = [connection.downloadAddress("/a"), connection.uploadTicket("/", { name: "b", size: 1 })];
		const [a, b] = socket().sent.slice(-2) as { request: number }[];
		socket().says({ type: "ticket", request: b.request, ticket: "tb" });
		socket().says({ type: "ticket", request: a.request, ticket: "ta" });
		expect(await Promise.all([first, second])).toEqual(["/api/download/ta", "tb"]);
	});

	it.each([
		["locked", () => socket().says({ type: "typing", on: false })],
		["offline", () => socket().close()],
		["failed", () => vi.advanceTimersByTime(15_000)],
	])("does not wait for ever: %s", async (reason, happens) => {
		connection.setTyping(true);
		const asked = connection.browse("home", false);
		const failed = expect(asked).rejects.toMatchObject({ reason });
		happens();
		await failed;
	});
});
