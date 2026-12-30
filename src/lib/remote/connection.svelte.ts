// FR-24: the phone's side of remote access. Runs in the phone's browser, not
// in the app: no Tauri API here.

import { untrack } from "svelte";
import type { ProgramState } from "$lib/program-status";
import { FilesError, type Failure, type Listing, type Place } from "./files.svelte";
import { panesOf, type RemotePane, type RemoteTab } from "./layout";

export interface RemoteProject {
	id: string;
	name: string;
	/** The sidebar folder it is in. */
	folder?: string;
}

type Message =
	| { type: "workspace"; tabs: RemoteTab[]; projects: RemoteProject[] }
	| { type: "typing"; on: boolean }
	| ({ type: "folder"; request: number } & Listing)
	| { type: "ticket"; request: number; ticket: string }
	| { type: "failed"; request: number; reason: Failure }
	| { type: "snapshot"; session: string; rows: number; cols: number; data: string }
	| { type: "output"; session: string; data: string }
	| { type: "resized"; session: string; rows: number; cols: number }
	| { type: "closed" | "unavailable"; session: string };

/** What a terminal on screen does with what arrives. */
export interface Screen {
	reset(rows: number, cols: number, data: string): void;
	write(data: string): void;
	resize(rows: number, cols: number): void;
}

export type Phase =
	| "checking"
	/** Waiting for the user to allow this phone on the computer. */
	| "asking"
	| "refused"
	| "unpaired"
	| "connected"
	/** The computer is off, the app is closed or remote access is off. */
	| "unreachable";

/** Characters per message. Written out as JSON one can take six bytes, and the
 *  computer accepts 64 KiB. */
const MAX_INPUT = 8000;

/** The computer needs up to two seconds to tell about a new terminal. */
export const OPENING_MS = 10_000;

/** The computer gives its disk five seconds. */
const FILES_MS = 15_000;

const RETRY_MS = [1000, 2000, 5000, 10000];

export class RemoteConnection {
	phase = $state<Phase>("checking");
	tabs = $state<RemoteTab[]>([]);
	projects = $state<RemoteProject[]>([]);
	/** Why there is nothing to see in a terminal. */
	notices = $state<Record<string, "closed" | "unavailable">>({});

	/** The project being opened from this phone, and whether that failed. */
	opening = $state<{ project: string; failed: boolean } | null>(null);
	private openingTimer: ReturnType<typeof setTimeout> | undefined;

	/** The pane a new one is being opened beside, the terminals there were
	 *  before, and whether that failed. */
	adding = $state.raw<{ session: string; before: string[]; failed: boolean } | null>(null);
	private addingTimer: ReturnType<typeof setTimeout> | undefined;

	/** Requests about files the computer has not answered yet. */
	private waiting = new Map<number, { resolve: (answer: unknown) => void; reject: (reason: FilesError) => void }>();
	private requests = 0;

	/** What this phone asked for is there: a tab, or a new pane in one. */
	onOpened: ((tab: RemoteTab, session: string | null) => void) | undefined;

	/** Terminals this phone has closed. */
	private closing: string[] = [];

	closedHere(session: string): boolean {
		return this.closing.includes(session);
	}

	/** The computer has the last word: it refuses input while this is off, and
	 *  switches it off after 10 minutes without any (ADR-0019, rule 7). */
	typing = $state(false);

	/** Sizes asked for, from the one the terminal has to the newest. */
	private sizes = $state<string[]>([]);
	private sized = $state<string | null>(null);

	/** The terminal has, or is about to get, the size this phone asked for. */
	fitted(session: string): boolean {
		return this.typing && this.sized === session && this.sizes.length > 0;
	}

	/** The terminals that can be seen now. */
	private visible: string[] = [];

	looksAt(sessions: string[]): void {
		this.visible = sessions;
		// Called from effects, which must not run again for what this changes.
		untrack(() => this.noteSeen());
	}

	/** Terminals whose "done" or "failed" has been seen on this phone. The
	 *  computer keeps saying it until someone looks at them there. */
	private seen = $state.raw<string[]>([]);

	statusOf(pane: RemotePane): ProgramState | undefined {
		return this.seen.includes(pane.session) ? undefined : pane.status;
	}

	private noteSeen(): void {
		const over = this.tabs
			.flatMap((tab) => panesOf(tab.root))
			.filter(({ status }) => status === "done" || status === "error")
			.map((pane) => pane.session);
		this.seen = over.filter((session) => this.visible.includes(session) || this.seen.includes(session));
	}

	/** The computer's page when this one was loaded. A tab stays open while the
	 *  app is updated, and would go on with the old page. */
	private page: string | null = null;
	private outdated = false;

	constructor(private readonly reload = () => location.reload()) {}

	private socket: WebSocket | null = null;
	private screens = new Map<string, Screen>();
	/** What the computer was last asked for. */
	private asked: string[] = [];
	private asking = false;
	private retries = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private busy = false;

	/** `secret` comes from the QR code. */
	async start(secret: string | null): Promise<void> {
		if (!secret || this.socket) return this.connect();
		clearTimeout(this.timer);
		this.phase = "asking";
		try {
			const response = await fetch("/api/pair", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ secret }),
			});
			// A phone that is already paired may scan again; let it in anyway.
			if (!response.ok && !(await this.paired())) {
				this.phase = "refused";
				return;
			}
		} catch {
			this.retryLater();
			return;
		}
		await this.connect();
	}

	private async paired(): Promise<boolean> {
		const { status, headers } = await fetch("/api/me");
		if (status === 401) return false;
		if (status !== 204) throw new Error(`unexpected answer ${status}`);
		const page = headers.get("x-page");
		this.page ??= page;
		this.outdated = page !== this.page;
		return true;
	}

	/** Also called when the page is shown again: phones cut connections of
	 *  pages in the background without telling them. */
	async connect(): Promise<void> {
		if (this.busy || this.socket) return;
		this.busy = true;
		clearTimeout(this.timer);
		try {
			if (!(await this.paired())) this.forget();
			else if (this.outdated) this.reload();
			else this.openSocket();
		} catch {
			this.retryLater();
		} finally {
			this.busy = false;
		}
	}

	/** The computer does not know this phone (any more): nothing it showed may
	 *  stay on the screen. */
	private forget(): void {
		this.phase = "unpaired";
		this.tabs = [];
		this.projects = [];
		this.opening = null;
		this.adding = null;
	}

	private retryLater(): void {
		this.phase = "unreachable";
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.connect(), RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)]);
	}

	private openSocket(): void {
		const socket = new WebSocket(`wss://${location.host}/api/ws`);
		this.socket = socket;
		socket.onopen = () => {
			this.phase = "connected";
			this.retries = 0;
			this.asked = [];
			if (this.screens.size) this.ask();
		};
		socket.onmessage = (event) => this.receive(JSON.parse(event.data));
		socket.onclose = () => {
			if (this.socket !== socket) return;
			this.socket = null;
			this.typing = false;
			this.giveUp("offline");
			this.retryLater();
		};
	}

	private send(message: object): void {
		if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
	}

	/** Once for all terminals that come and go in one go. */
	private askSoon(): void {
		if (this.asking) return;
		this.asking = true;
		queueMicrotask(() => {
			this.asking = false;
			this.ask();
		});
	}

	private ask(): void {
		this.asked = [...this.screens.keys()];
		this.send({ type: "view", sessions: this.asked });
	}

	/** From the beginning, for a terminal that did not arrive. */
	retry(session: string): void {
		delete this.notices[session];
		this.send({ type: "view", sessions: this.asked.filter((s) => s !== session) });
		this.ask();
	}

	private receive(message: Message): void {
		if (message.type === "workspace") {
			this.tabs = message.tabs;
			this.projects = message.projects;
			this.noteSeen();
			const opened = this.opening && this.tabs.find((tab) => tab.project === this.opening?.project);
			if (opened) {
				clearTimeout(this.openingTimer);
				this.opening = null;
				this.onOpened?.(opened, null);
			}
			this.findAdded();
			return;
		}
		if (message.type === "typing") {
			this.typing = message.on;
			if (!message.on) {
				this.unsize();
				this.giveUp("locked");
			}
			return;
		}
		if (message.type === "folder" || message.type === "ticket" || message.type === "failed") {
			const waiting = this.waiting.get(message.request);
			if (message.type === "failed") waiting?.reject(new FilesError(message.reason));
			else waiting?.resolve(message.type === "ticket" ? message.ticket : message);
			return;
		}
		const { session } = message;
		const screen = this.screens.get(session);
		// Left over from a terminal looked at before.
		if (!screen) return;
		switch (message.type) {
			case "snapshot":
				delete this.notices[session];
				screen.reset(message.rows, message.cols, message.data);
				break;
			case "output":
				screen.write(message.data);
				break;
			case "resized":
				// A size this phone did not ask for: the computer took it back.
				if (session === this.sized) this.arrived(`${message.rows}x${message.cols}`);
				screen.resize(message.rows, message.cols);
				break;
			default:
				// Its place on the screen goes with the next list of tabs.
				if (!this.closedHere(session)) this.notices[session] = message.type;
		}
	}

	private arrived(size: string): void {
		const index = this.sizes.indexOf(size);
		this.sizes = index < 0 ? [] : this.sizes.slice(index);
	}

	private unsize(): void {
		this.sizes = [];
		this.sized = null;
	}

	/** Shows a terminal on `screen` until the function returned is called. */
	view(session: string, screen: Screen): () => void {
		this.screens.set(session, screen);
		this.askSoon();
		return () => {
			this.screens.delete(session);
			delete this.notices[session];
			if (this.sized === session) this.unsize();
			this.askSoon();
		};
	}

	/** Counts at once: the computer reads messages in order, so what is typed
	 *  right after switching it on is already accepted. */
	setTyping(on: boolean): void {
		if (this.phase !== "connected") return;
		this.typing = on;
		this.unsize();
		this.send({ type: on ? "unlock" : "lock" });
	}

	/** Gives the terminal this size on the computer too, `null` its own again.
	 *  Only one has the phone's size at a time. */
	fit(session: string, size: { rows: number; cols: number } | null): void {
		if (!this.typing) return;
		if (size) {
			this.sizes = [...(this.sized === session ? this.sizes : []), `${size.rows}x${size.cols}`];
			this.sized = session;
		} else if (this.sized === session) this.unsize();
		this.send({ type: "fit", session, size: size && [size.rows, size.cols] });
	}

	/** Opens a terminal on the computer for a project that has none; only
	 *  while typing is on, which the computer checks too. */
	openProject(project: string): void {
		if (!this.typing) return;
		clearTimeout(this.openingTimer);
		this.opening = { project, failed: false };
		this.openingTimer = setTimeout(() => (this.opening = { project, failed: true }), OPENING_MS);
		this.send({ type: "start", project });
	}

	/** Opens a shell beside this terminal on the computer; as `openProject`. */
	splitPane(session: string): void {
		if (!this.typing || (this.adding && !this.adding.failed)) return;
		clearTimeout(this.addingTimer);
		const before = this.tabs.flatMap((tab) => panesOf(tab.root)).map((pane) => pane.session);
		const adding = { session, before, failed: false };
		this.adding = adding;
		this.addingTimer = setTimeout(() => (this.adding = { ...adding, failed: true }), OPENING_MS);
		this.send({ type: "split", session });
	}

	private findAdded(): void {
		const adding = this.adding;
		if (!adding) return;
		const tab = this.tabs.find(({ root }) => panesOf(root).some((pane) => pane.session === adding.session));
		const added = tab && panesOf(tab.root).find((pane) => !adding.before.includes(pane.session));
		if (tab && !added) return;
		clearTimeout(this.addingTimer);
		this.adding = null;
		if (tab && added) this.onOpened?.(tab, added.session);
	}

	/** Ends this terminal on the computer, with what runs in it. */
	closePane(session: string): void {
		if (!this.typing) return;
		this.closing.push(session);
		this.send({ type: "close", session });
	}

	/** Ends all terminals of this tab on the computer. */
	closeTab(tab: RemoteTab): void {
		if (!this.typing) return;
		this.closing.push(...panesOf(tab.root).map((pane) => pane.session));
		this.send({ type: "closetab", tab: tab.id });
	}

	private request<T>(message: object): Promise<T> {
		if (this.phase !== "connected") return Promise.reject(new FilesError("offline"));
		if (!this.typing) return Promise.reject(new FilesError("locked"));
		const request = this.requests++;
		let timer: ReturnType<typeof setTimeout> | undefined;
		return new Promise<unknown>((resolve, reject) => {
			this.waiting.set(request, { resolve, reject });
			timer = setTimeout(() => reject(new FilesError("failed")), FILES_MS);
			this.send({ ...message, request });
		}).finally(() => {
			clearTimeout(timer);
			this.waiting.delete(request);
		}) as Promise<T>;
	}

	private giveUp(reason: Failure): void {
		for (const { reject } of this.waiting.values()) reject(new FilesError(reason));
	}

	/** What is in a folder of the computer. As everything about files, only
	 *  while typing is on, which the computer checks too. `auto`: not asked
	 *  for by the user, so it does not keep typing on. */
	browse(place: Place, hidden: boolean, auto = false): Promise<Listing> {
		return this.request({ type: "browse", place, hidden, auto });
	}

	/** Where this file can be fetched, for a minute. */
	async downloadAddress(path: string): Promise<string> {
		return `/api/download/${await this.request<string>({ type: "download", path })}`;
	}

	/** For sending one file, within a minute. */
	uploadTicket(folder: string, { name, size }: { name: string; size: number }): Promise<string> {
		return this.request({ type: "upload", folder, name, size });
	}

	input(session: string, data: string): void {
		if (!this.typing) return;
		for (let start = 0; start < data.length; ) {
			let end = Math.min(start + MAX_INPUT, data.length);
			// Not between the two halves of one character.
			if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
			this.send({ type: "input", session, data: data.slice(start, end) });
			start = end;
		}
	}

	stop(): void {
		clearTimeout(this.timer);
		clearTimeout(this.openingTimer);
		clearTimeout(this.addingTimer);
		this.giveUp("offline");
		const socket = this.socket;
		this.socket = null;
		socket?.close();
	}
}
