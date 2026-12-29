// FR-24: the desktop's view of remote access. The backend owns the state and
// says when to read it again.
import { listen } from "@tauri-apps/api/event";
import { errorMessage, remoteDeliverSnapshot, remoteStatus, type ProjectDto, type RemoteStatusDto } from "$lib/api";
import { setPhoneSize } from "$lib/phone-size.svelte";
import { takeSnapshot } from "$lib/remote-snapshot";
import { appStore } from "$lib/stores/app.svelte";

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

	/** Call once at startup, with what a phone may do here (FR-29). The backend
	 *  has checked that it may. */
	async start(phone: {
		/** As a click on the project in the sidebar. */
		openProject: (project: ProjectDto) => void;
		splitPane: (session: string) => unknown;
		closePane: (session: string) => unknown;
		closeTab: (tab: string) => unknown;
	}): Promise<void> {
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
		await listen<string>("remote-open-project", ({ payload }) => {
			const project = appStore.allProjects.find((p) => p.id === payload);
			if (project) phone.openProject(project);
		});
		await listen<string>("remote-split-pane", ({ payload }) => phone.splitPane(payload));
		await listen<string>("remote-close-pane", ({ payload }) => phone.closePane(payload));
		await listen<string>("remote-close-tab", ({ payload }) => phone.closeTab(payload));
		await this.refresh();
	}
}

export const remoteStore = new RemoteStore();
