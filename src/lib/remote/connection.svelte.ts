// FR-24: the phone's side of remote access. Runs in the phone's browser, not
// in the app: no Tauri API here.

import type { ProgramState } from "$lib/program-status";

export interface RemotePane {
	session: string;
	folder: string;
	/** What its program says it is doing (FR-28). */
	status?: ProgramState;
}

export interface RemoteTab {
	name: string;
	panes: RemotePane[];
}

type Message =
	| { type: "workspace"; tabs: RemoteTab[] }
	| { type: "typing"; on: boolean }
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

const RETRY_MS = [1000, 2000, 5000, 10000];

export class RemoteConnection {
	phase = $state<Phase>("checking");
	tabs = $state<RemoteTab[]>([]);
	/** The terminal being looked at. */
	session = $state<string | null>(null);
	/** Why there is nothing to see in it. */
	notice = $state<"closed" | "unavailable" | null>(null);

	/** The computer has the last word: it refuses input while this is off, and
	 *  switches it off after 10 minutes without any (ADR-0019, rule 7). */
	typing = $state(false);

	/** Sizes asked for, from the one the terminal has to the newest. */
	private sizes = $state<string[]>([]);
	/** The terminal has, or is about to get, the size this phone asked for. */
	get fitted(): boolean {
		return this.typing && this.sizes.length > 0;
	}

	/** Terminals whose "done" or "failed" has been seen on this phone. The
	 *  computer keeps saying it until someone looks at them there. */
	private seen = $state.raw<string[]>([]);

	statusOf(pane: RemotePane): ProgramState | undefined {
		return this.seen.includes(pane.session) ? undefined : pane.status;
	}

	private noteSeen(): void {
		const over = this.tabs
			.flatMap((tab) => tab.panes)
			.filter(({ status }) => status === "done" || status === "error")
			.map((pane) => pane.session);
		this.seen = over.filter((session) => session === this.session || this.seen.includes(session));
	}

	private socket: WebSocket | null = null;
	private screen: Screen | null = null;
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
		const { status } = await fetch("/api/me");
		if (status === 401) return false;
		if (status !== 204) throw new Error(`unexpected answer ${status}`);
		return true;
	}

	/** Also called when the page is shown again: phones cut connections of
	 *  pages in the background without telling them. */
	async connect(): Promise<void> {
		if (this.busy || this.socket) return;
		this.busy = true;
		clearTimeout(this.timer);
		try {
			if (await this.paired()) this.openSocket();
			else this.forget();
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
		this.session = null;
		this.screen = null;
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
			if (this.session) this.request(this.session);
		};
		socket.onmessage = (event) => this.receive(JSON.parse(event.data));
		socket.onclose = () => {
			if (this.socket !== socket) return;
			this.socket = null;
			this.typing = false;
			this.retryLater();
		};
	}

	private send(message: object): void {
		if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
	}

	private request(session: string): void {
		this.notice = null;
		this.send({ type: "open", session });
	}

	private receive(message: Message): void {
		if (message.type === "workspace") {
			this.tabs = message.tabs;
			this.noteSeen();
			return;
		}
		if (message.type === "typing") {
			this.typing = message.on;
			if (!message.on) this.sizes = [];
			return;
		}
		// Left over from the terminal looked at before.
		if (message.session !== this.session) return;
		switch (message.type) {
			case "snapshot":
				this.notice = null;
				this.screen?.reset(message.rows, message.cols, message.data);
				break;
			case "output":
				this.screen?.write(message.data);
				break;
			case "resized":
				// A size this phone did not ask for: the computer took it back.
				this.arrived(`${message.rows}x${message.cols}`);
				this.screen?.resize(message.rows, message.cols);
				break;
			default:
				this.notice = message.type;
		}
	}

	private arrived(size: string): void {
		const index = this.sizes.indexOf(size);
		this.sizes = index < 0 ? [] : this.sizes.slice(index);
	}

	view(session: string, screen: Screen): void {
		this.session = session;
		this.screen = screen;
		this.noteSeen();
		this.request(session);
	}

	/** Counts at once: the computer reads messages in order, so what is typed
	 *  right after switching it on is already accepted. */
	setTyping(on: boolean): void {
		if (this.phase !== "connected") return;
		this.typing = on;
		this.sizes = [];
		this.send({ type: on ? "unlock" : "lock" });
	}

	/** Gives the terminal this size on the computer too, `null` its own again. */
	fit(size: { rows: number; cols: number } | null): void {
		if (!this.typing) return;
		this.sizes = size ? [...this.sizes, `${size.rows}x${size.cols}`] : [];
		this.send({ type: "fit", size: size && [size.rows, size.cols] });
	}

	/** To the terminal being looked at. */
	input(data: string): void {
		if (!this.typing) return;
		for (let start = 0; start < data.length; ) {
			let end = Math.min(start + MAX_INPUT, data.length);
			// Not between the two halves of one character.
			if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
			this.send({ type: "input", data: data.slice(start, end) });
			start = end;
		}
	}

	leave(): void {
		this.session = null;
		this.sizes = [];
		this.screen = null;
		this.notice = null;
		this.send({ type: "close" });
	}

	stop(): void {
		clearTimeout(this.timer);
		const socket = this.socket;
		this.socket = null;
		socket?.close();
	}
}
