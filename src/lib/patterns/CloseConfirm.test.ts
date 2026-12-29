import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";

const { listeners, runningCommands, answerClose } = vi.hoisted(() => ({
	listeners: new Map<string, (event: { payload: unknown }) => unknown>(),
	runningCommands: vi.fn(),
	answerClose: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: async (name: string, handler: (event: { payload: unknown }) => unknown) => {
		listeners.set(name, handler);
		return () => listeners.delete(name);
	},
}));
vi.mock("$lib/api", async (original) => ({ ...(await original<object>()), runningCommands, answerClose }));
vi.mock("$lib/focus-active-terminal", () => ({ focusActiveTerminal: vi.fn() }));

import CloseConfirm from "./CloseConfirm.svelte";
import { closeGuard } from "$lib/stores/close-guard.svelte";

const close = vi.fn();
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(async () => {
	runningCommands.mockReset().mockResolvedValue([]);
	answerClose.mockReset().mockResolvedValue(undefined);
	close.mockReset();
	closeGuard.question = null;
	await closeGuard.start();
	render(CloseConfirm);
});

describe("closing a terminal", () => {
	it("closes at once when nothing is running, or when that cannot be found out", async () => {
		await closeGuard.closeTerminals(["a"], close);
		expect(close).toHaveBeenCalledTimes(1);

		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		runningCommands.mockRejectedValue(new Error("ipc"));
		await closeGuard.closeTerminals(["a"], close);
		expect(close).toHaveBeenCalledTimes(2);
		error.mockRestore();
	});

	it("asks first while a program is running, and names it", async () => {
		runningCommands.mockResolvedValue(["vim"]);
		await closeGuard.closeTerminals(["a"], close);
		expect(close).not.toHaveBeenCalled();
		expect(await screen.findByRole("dialog", { name: "Close this terminal?" })).toHaveTextContent("vim is still running");

		await fireEvent.click(button("Close terminal"));
		expect(close).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("keeps the terminal when the answer is no", async () => {
		runningCommands.mockResolvedValue(["vim"]);
		await closeGuard.closeTerminals(["a"], close);
		await fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
		expect(close).not.toHaveBeenCalled();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("ignores a second request while the first is being checked", async () => {
		await Promise.all([closeGuard.closeTerminals(["a"], close), closeGuard.closeTerminals(["a"], close)]);
		expect(close).toHaveBeenCalledTimes(1);
	});
});

describe("closing the app", () => {
	const ask = (programs: string[]) => listeners.get("close-blocked")!({ payload: programs });

	it("lists what is running, each name once", async () => {
		ask(["vim", "node", "vim"]);
		const dialog = await screen.findByRole("dialog", { name: "Close Terminal Navigator?" });
		expect(dialog).toHaveTextContent("3 programs are still running: vim, node.");
	});

	it("keeps the keyboard in the dialog when the second click of a double click lands beside it", async () => {
		ask(["vim"]);
		const dialog = await screen.findByRole("dialog");
		// false: the browser's default, which takes the focus away, was prevented.
		expect(await fireEvent.mouseDown(dialog.parentElement!)).toBe(false);
		expect(await fireEvent.mouseDown(dialog)).toBe(true);
	});

	it("is not replaced by a question about a terminal", async () => {
		ask(["vim"]);
		runningCommands.mockResolvedValue(["node"]);
		await closeGuard.closeTerminals(["a"], close);
		expect(closeGuard.question?.what).toBe("app");
		expect(close).not.toHaveBeenCalled();
	});

	it("tells the backend either answer", async () => {
		ask(["vim"]);
		await fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
		expect(answerClose).toHaveBeenLastCalledWith(false);
		ask(["vim"]);
		await fireEvent.click(await screen.findByRole("button", { name: "Close app" }));
		expect(answerClose).toHaveBeenLastCalledWith(true);
	});
});
