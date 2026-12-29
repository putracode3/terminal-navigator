// FR-24: the desktop's controls, Settings group and pairing question.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import type { RemoteStatusDto } from "$lib/api";

const api = vi.hoisted(() => ({
	remoteStatus: vi.fn(),
	remoteStart: vi.fn(),
	remoteStop: vi.fn(),
	remoteOfferPairing: vi.fn(),
	remoteCancelPairing: vi.fn(),
	remoteAnswerPairing: vi.fn(),
	remoteRemoveDevice: vi.fn(),
	remoteDeliverSnapshot: vi.fn(),
}));
vi.mock("$lib/api", async (original) => ({ ...(await original<typeof import("$lib/api")>()), ...api }));

const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
		listeners.set(name, handler);
		return () => {};
	}),
}));
const takeSnapshot = vi.hoisted(() => vi.fn());
vi.mock("$lib/remote-snapshot", () => ({ takeSnapshot }));

import RemoteAccessSettings from "./RemoteAccessSettings.svelte";
import RemotePairPrompt from "./RemotePairPrompt.svelte";
import { appStore } from "$lib/stores/app.svelte";
import { remoteStore } from "$lib/stores/remote.svelte";

const OFF: RemoteStatusDto = { enabled: false, problem: null, devices: [], request: null, refused: 0 };
const ON = { ...OFF, enabled: true };

function backendSays(status: RemoteStatusDto) {
	api.remoteStatus.mockResolvedValue(status);
	remoteStore.status = status;
}

beforeEach(() => {
	vi.resetAllMocks();
	for (const fn of Object.values(api)) fn.mockResolvedValue(undefined);
	api.remoteOfferPairing.mockResolvedValue({ url: "https://x/remote#pair=s", size: 29, path: "M4 4h1v1h-1z", seconds: 120 });
	backendSays(OFF);
});

describe("Settings: remote access", () => {
	it("switches on, and shows why when it cannot", async () => {
		api.remoteStart.mockRejectedValue({ kind: "remote", message: "Tailscale is not connected." });
		render(RemoteAccessSettings);
		await fireEvent.click(screen.getByRole("radio", { name: "On" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Tailscale is not connected.");
		expect(screen.queryByRole("button", { name: "Connect a phone" })).toBeNull();
	});

	it("shows a code until a phone uses it", async () => {
		backendSays(ON);
		render(RemoteAccessSettings);
		await fireEvent.click(screen.getByRole("button", { name: "Connect a phone" }));
		expect(await screen.findByRole("img", { name: /QR code/ })).toBeInTheDocument();
		remoteStore.status = { ...ON, request: { id: "r", name: "Android, Chrome" } };
		await waitFor(() => expect(screen.queryByRole("img", { name: /QR code/ })).toBeNull());
	});

	it("withdraws the code when Settings closes", async () => {
		backendSays(ON);
		const { unmount } = render(RemoteAccessSettings);
		await fireEvent.click(screen.getByRole("button", { name: "Connect a phone" }));
		await screen.findByRole("img", { name: /QR code/ });
		unmount();
		expect(api.remoteCancelPairing).toHaveBeenCalledOnce();
	});

	it("removes a phone, also while switched off", async () => {
		backendSays({ ...OFF, devices: [{ id: "d", name: "Android, Chrome", pairedAt: "2026-12-29T00:00:00Z", connected: false }] });
		render(RemoteAccessSettings);
		await fireEvent.click(screen.getByRole("button", { name: "Remove Android, Chrome" }));
		expect(api.remoteRemoveDevice).toHaveBeenCalledWith("d");
	});

	it("mentions refused attempts", () => {
		backendSays({ ...ON, refused: 2 });
		render(RemoteAccessSettings);
		expect(screen.getByRole("status")).toHaveTextContent("2 attempts");
	});
});

describe("the question about a new phone", () => {
	const asking = { ...ON, request: { id: "r", name: "Android, Chrome (me@example.com)" } };

	it("lets it in only on Allow", async () => {
		backendSays(asking);
		render(RemotePairPrompt);
		expect(screen.getByRole("dialog")).toHaveTextContent("Android, Chrome (me@example.com)");
		await fireEvent.click(screen.getByRole("button", { name: "Allow" }));
		expect(api.remoteAnswerPairing).toHaveBeenCalledWith("r", true);
	});

	it.each(["Don't allow", "Close dialog"])("%s means no", async (name) => {
		backendSays(asking);
		render(RemotePairPrompt);
		await fireEvent.click(screen.getByRole("button", { name }));
		expect(api.remoteAnswerPairing).toHaveBeenCalledWith("r", false);
	});

	it("says when the phone has given up", async () => {
		backendSays(asking);
		api.remoteAnswerPairing.mockRejectedValue({ kind: "remote", message: "The phone is no longer waiting." });
		api.remoteStatus.mockResolvedValue(ON);
		render(RemotePairPrompt);
		await fireEvent.click(screen.getByRole("button", { name: "Allow" }));
		expect(await screen.findByText("The phone is no longer waiting.")).toBeInTheDocument();
	});
});

describe("remoteStore", () => {
	it("re-reads the status when told, and answers snapshot requests", async () => {
		await remoteStore.start({ openProject: vi.fn(), splitPane: vi.fn(), closePane: vi.fn(), closeTab: vi.fn() });
		const phone = { id: "d", name: "P", pairedAt: "", connected: true };
		api.remoteStatus.mockResolvedValue({ ...ON, devices: [phone, { ...phone, id: "e", connected: false }] });
		listeners.get("remote-changed")!({ payload: null });
		await waitFor(() => expect(remoteStore.connectedCount).toBe(1));

		const snapshot = { data: "x", rows: 1, cols: 2, seq: 3 };
		takeSnapshot.mockResolvedValue(snapshot);
		listeners.get("remote-snapshot")!({ payload: { requestId: "q", sessionId: "s" } });
		await waitFor(() => expect(api.remoteDeliverSnapshot).toHaveBeenCalledWith("q", snapshot));
		expect(takeSnapshot).toHaveBeenCalledWith("s");
	});

	it("opens the project a phone asks for, and no unknown one", async () => {
		const open = vi.fn();
		const [splitPane, closePane, closeTab] = [vi.fn(), vi.fn(), vi.fn()];
		await remoteStore.start({ openProject: open, splitPane, closePane, closeTab });
		listeners.get("remote-split-pane")!({ payload: "s" });
		listeners.get("remote-close-pane")!({ payload: "t" });
		expect(splitPane).toHaveBeenCalledExactlyOnceWith("s");
		expect(closePane).toHaveBeenCalledExactlyOnceWith("t");
		listeners.get("remote-close-tab")!({ payload: "u" });
		expect(closeTab).toHaveBeenCalledExactlyOnceWith("u");
		const project = { id: "p", name: "Shop", path: "/shop", setupCommands: [], notes: "" };
		appStore.finishLoading([{ type: "project", ...project }]);
		listeners.get("remote-open-project")!({ payload: "gone" });
		listeners.get("remote-open-project")!({ payload: "p" });
		expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(project));
	});

	it("ignores an old answer that arrives late", async () => {
		let late!: (status: RemoteStatusDto) => void;
		api.remoteStatus.mockReturnValueOnce(new Promise((r) => (late = r))).mockResolvedValueOnce(ON);
		const first = remoteStore.refresh();
		await remoteStore.refresh();
		late(OFF);
		await first;
		expect(remoteStore.status.enabled).toBe(true);
	});
});
