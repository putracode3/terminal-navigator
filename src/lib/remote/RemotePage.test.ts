import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import RemotePage from "./RemotePage.svelte";

const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => ({ status: 401, ok: false }));

afterEach(() => {
	vi.unstubAllGlobals();
	fetchMock.mockClear();
});

it("uses a code scanned while the page is already open, and takes it out of the address", async () => {
	vi.stubGlobal("fetch", fetchMock);
	render(RemotePage);
	await screen.findByText("This phone is not connected yet");

	location.hash = "#pair=secret";
	await screen.findByText("Not connected");
	expect(fetchMock.mock.calls.find(([path]) => path === "/api/pair")?.[1]?.body).toBe('{"secret":"secret"}');
	expect(location.hash).toBe("");
});
