// FR-24: the desktop's view of remote access. The backend owns the state and
// says when to read it again.
import { listen } from "@tauri-apps/api/event";
import { errorMessage, remoteDeliverSnapshot, remoteStatus, type RemoteStatusDto } from "$lib/api";
import { setPhoneSize } from "$lib/phone-size.svelte";
import { takeSnapshot } from "$lib/remote-snapshot";

class RemoteStore {
	status = $state<RemoteStatusDto>({ enabled: false, problem: null, devices: [], request: null, refused: 0 });
	connectedCount = $derived(this.status.devices.filter((d) => d.connected).length);

	private latest = 0;

	async refresh(): Promise<void> {
		// Answers can overtake each other; only the newest question counts.
		const question = ++this.latest;
		const status = await remoteStatus();
		if (question === this.latest) this.status = status;
	}

	/** Call once at startup. */
	async start(): Promise<void> {
		const report = (err: unknown) => console.error("remote access:", errorMessage(err));
		await listen("remote-changed", () => this.refresh().catch(report));
		await listen<{ sessionId: string; size: [number, number] | null }>("remote-fit", ({ payload: { sessionId, size } }) =>
			setPhoneSize(sessionId, size && { rows: size[0], cols: size[1] }),
		);
		await listen<{ requestId: string; sessionId: string }>("remote-snapshot", async ({ payload }) => {
			try {
				const snapshot = await takeSnapshot(payload.sessionId);
				if (snapshot) await remoteDeliverSnapshot(payload.requestId, snapshot);
			} catch (err) {
				report(err);
			}
		});
		await this.refresh();
	}
}

export const remoteStore = new RemoteStore();
