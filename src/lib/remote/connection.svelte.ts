// FR-24: the phone's side of remote access. Runs in the phone's browser, not
// in the app: no Tauri API here.

export interface RemotePane {
	session: string;
	folder: string;
}

export interface RemoteTab {
	name: string;
	panes: RemotePane[];
}

type Message =
	| { type: "workspace"; tabs: RemoteTab[] }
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

const RETRY_MS = [1000, 2000, 5000, 10000];

export class RemoteConnection {
	phase = $state<Phase>("checking");
	tabs = $state<RemoteTab[]>([]);
	/** The terminal being looked at. */
	session = $state<string | null>(null);
	/** Why there is nothing to see in it. */
	notice = $state<"closed" | "unavailable" | null>(null);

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
				this.screen?.resize(message.rows, message.cols);
				break;
			default:
				this.notice = message.type;
		}
	}

	view(session: string, screen: Screen): void {
		this.session = session;
		this.screen = screen;
		this.request(session);
	}

	leave(): void {
		this.session = null;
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
