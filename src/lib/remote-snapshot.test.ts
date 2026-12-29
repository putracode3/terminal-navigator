import { afterEach, describe, expect, it } from "vitest";
import { Terminal } from "@xterm/headless";
import { takeSnapshot } from "./remote-snapshot";
import { __resetTerminalRegistryForTests, registerTerminalHandle, type TerminalHandle } from "./terminal-registry";

function desktop() {
	const term = new Terminal({ rows: 4, cols: 20, allowProposedApi: true });
	const handle = { term, batches: 0 } as unknown as TerminalHandle;
	registerTerminalHandle("s", handle);
	const output = (text: string) => {
		handle.batches += 1;
		term.write(text);
	};
	return { term, output };
}

function screen(term: Terminal): string[] {
	const buffer = term.buffer.active;
	return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? "");
}

async function phoneWith(snapshot: { data: string; rows: number; cols: number }, more = ""): Promise<Terminal> {
	const term = new Terminal({ rows: snapshot.rows, cols: snapshot.cols, allowProposedApi: true });
	await new Promise<void>((done) => term.write(snapshot.data + more, done));
	return term;
}

afterEach(__resetTerminalRegistryForTests);

describe("takeSnapshot", () => {
	it("contains exactly the batches it says, though more is written meanwhile", async () => {
		const { term, output } = desktop();
		output("one\r\n");
		output("two\r\n");
		const pending = takeSnapshot("s");
		output("three\r\n");
		const snapshot = (await pending)!;

		expect(snapshot).toMatchObject({ seq: 2, rows: 4, cols: 20 });
		expect(snapshot.data).not.toContain("three");
		const phone = await phoneWith(snapshot, "three\r\n");
		await new Promise<void>((done) => term.write("", done));
		expect(screen(phone)).toEqual(screen(term));
	});

	it("carries a full-screen program over, and what is behind it", async () => {
		const { output } = desktop();
		output("$ vim\r\n\x1b[?1049h\x1b[2J\x1b[HEDITOR");
		const phone = await phoneWith((await takeSnapshot("s"))!);
		expect(phone.buffer.active.type).toBe("alternate");
		expect(screen(phone)[0]).toBe("EDITOR");
		await new Promise<void>((done) => phone.write("\x1b[?1049l", done));
		expect(screen(phone)[0]).toBe("$ vim");
	});

	it("limits the output above the screen", async () => {
		const { term, output } = desktop();
		term.options.scrollback = 5000;
		output("line\r\n".repeat(3000));
		const phone = await phoneWith((await takeSnapshot("s"))!);
		expect(phone.buffer.active.length).toBeLessThanOrEqual(1004);
	});

	it("has nothing to give for a pane that is gone", async () => {
		expect(await takeSnapshot("gone")).toBeNull();
	});
});
