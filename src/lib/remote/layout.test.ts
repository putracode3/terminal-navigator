import { expect, it } from "vitest";
import { onScreen, paneLabel, place, type RemoteTab } from "./layout";

const tab: RemoteTab = {
	id: "t",
	name: "Shop",
	root: {
		direction: "row",
		sizes: [1, 3],
		children: [
			{ session: "a", folder: "shop" },
			{ direction: "column", sizes: [0.5, 0.5], children: [{ session: "b", folder: "api" }, { session: "c", folder: "api" }] },
		],
	},
};
const rects = (stacked: boolean) => place(tab.root, stacked).map((p) => [p.pane.session, p.left, p.top, p.width, p.height]);

it("places panes as on the desktop", () => {
	expect(rects(false)).toEqual([
		["a", 0, 0, 25, 100],
		["b", 25, 0, 75, 50],
		["c", 25, 50, 75, 50],
	]);
});

it("stacks them in a column higher than the screen, all of the same height", () => {
	expect(rects(true)).toEqual([["a", 0, 0, 100, 60], ["b", 0, 60, 100, 60], ["c", 0, 120, 100, 60]]);
	expect(place(tab.root, true, 100).map((p) => [p.top, p.height])).toEqual([[0, 100], [100, 100], [200, 100]]);
});

it("counts a pane as on screen when at least half of it is", () => {
	const seen = (scrolled: number) => onScreen(place(tab.root, true), scrolled).map((p) => p.session);
	expect(seen(0)).toEqual(["a", "b"]);
	expect(seen(60)).toEqual(["b", "c"]);
	expect(seen(80)).toEqual(["b", "c"]);
});

it("fills the area with a single pane", () => {
	expect(place({ session: "a", folder: "x" }, true)).toEqual([
		{ pane: { session: "a", folder: "x" }, left: 0, top: 0, width: 100, height: 100 },
	]);
});

it("numbers panes only where there are several", () => {
	expect(paneLabel(tab, "c")).toBe("3. api");
	expect(paneLabel({ ...tab, root: { session: "a", folder: "shop" } }, "a")).toBe("shop");
});
