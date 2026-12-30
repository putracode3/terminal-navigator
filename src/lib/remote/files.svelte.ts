// FR-30: the computer's folders and files on the phone.
import type { RemoteConnection } from "./connection.svelte";

/** Where to look: the home folder, where a terminal is now, or a path. */
export type Place = "home" | { pane: string } | { folder: string };

export interface Entry {
	name: string;
	folder: boolean;
	size: number;
	/** Seconds since 1970; 0 if unknown. */
	modified: number;
}

export interface Listing {
	path: string;
	parent: string | null;
	entries: Entry[];
	/** Entries left out because there are too many. */
	more: number;
}

/** Why nothing came of a request about files. */
export type Failure = "locked" | "denied" | "missing" | "offline" | "full" | "failed";

export class FilesError extends Error {
	constructor(readonly reason: Failure) {
		super(reason);
	}
}

export const reasonOf = (error: unknown): Failure => (error instanceof FilesError ? error.reason : "failed");

export const pathIn = (folder: string, name: string) => (folder.endsWith("/") ? folder : `${folder}/`) + name;

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1) || path;

/** For the screen only: characters that are not seen or turn the text around
 *  could make a name look like another. */
export const shown = (name: string) => name.replace(/[\p{Cc}\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu, "\ufffd");

export function sizeText(bytes: number): string {
	let [size, unit] = [bytes, 0];
	while (size >= 1000 && unit < 4) [size, unit] = [size / 1000, unit + 1];
	return `${unit && size < 10 ? size.toFixed(1) : Math.round(size)} ${["B", "kB", "MB", "GB", "TB"][unit]}`;
}

/** What the computer sends as an image; anything larger is only saved. */
const MAX_PREVIEW = 30_000_000;
export const hasPreview = ({ name, size }: Entry) => size <= MAX_PREVIEW && /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name);

export interface Upload {
	id: number;
	file: File;
	folder: string;
	/** Another than the file's if that was taken on the computer. */
	name: string;
	sent: number;
	state: "waiting" | "sending" | "done" | Failure;
}

const FAILURES: Record<number, Failure> = { 403: "denied", 404: "missing", 507: "full" };

/** Files on their way to the computer, one after the other. Goes on while
 *  the list of files is closed. */
export class Uploads {
	list = $state<Upload[]>([]);
	/** A file has arrived in this folder. */
	onDone: ((folder: string) => void) | undefined;

	private request: XMLHttpRequest | null = null;
	private sending: number | null = null;
	private next = 0;

	constructor(private readonly connection: RemoteConnection) {}

	/** What to say about them while the list of files is closed. */
	get summary(): string | undefined {
		if (this.list.some(({ state }) => state === "sending")) return "Uploading…";
		return this.list.some(({ state }) => state === "waiting") ? "Uploads wait for Type" : undefined;
	}

	/** Typing is on again: goes on with what waited for it. */
	resume(): void {
		void this.run();
	}

	add(folder: string, files: Iterable<File>): void {
		for (const file of files) this.list.push({ id: this.next++, file, folder, name: file.name, sent: 0, state: "waiting" });
		void this.run();
	}

	retry(id: number): void {
		const upload = this.list.find((u) => u.id === id);
		if (!upload) return;
		upload.state = "waiting";
		void this.run();
	}

	/** Stops it if it is under way. */
	remove(id: number): void {
		this.list = this.list.filter((u) => u.id !== id);
		if (this.sending === id) this.request?.abort();
	}

	stop(): void {
		this.list = [];
		this.request?.abort();
	}

	private async run(): Promise<void> {
		if (this.sending !== null) return;
		for (let upload; (upload = this.list.find(({ state }) => state === "waiting")); ) {
			this.sending = upload.id;
			upload.state = "sending";
			upload.sent = 0;
			try {
				const ticket = await this.connection.uploadTicket(upload.folder, upload.file);
				// Taken off the list while the computer answered.
				if (!this.list.includes(upload)) continue;
				upload.name = await this.send(ticket, upload);
				upload.state = "done";
				this.onDone?.(upload.folder);
			} catch (error) {
				upload.state = reasonOf(error);
				// Not begun yet: `resume` goes on with it and those after it.
				if (upload.state === "locked") {
					upload.state = "waiting";
					return;
				}
			} finally {
				this.request = null;
				this.sending = null;
			}
		}
	}

	/** Not `fetch`, which does not tell how far it is. */
	private send(ticket: string, upload: Upload): Promise<string> {
		return new Promise((resolve, reject) => {
			const request = new XMLHttpRequest();
			this.request = request;
			request.open("POST", `/api/upload/${ticket}`);
			request.upload.onprogress = ({ loaded }) => (upload.sent = loaded);
			request.onload = () => {
				if (request.status === 200) resolve(JSON.parse(request.responseText).name);
				else reject(new FilesError(FAILURES[request.status] ?? "failed"));
			};
			request.onerror = request.onabort = () => reject(new FilesError("offline"));
			request.send(upload.file);
		});
	}
}
