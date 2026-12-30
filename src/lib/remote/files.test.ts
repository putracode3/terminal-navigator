import { expect, it } from "vitest";
import { hasPreview, nameOf, pathIn, shown, sizeText } from "./files.svelte";

it("puts paths together and takes them apart", () => {
	expect([pathIn("/", "a"), pathIn("/home", "a")]).toEqual(["/a", "/home/a"]);
	expect([nameOf("/"), nameOf("/home/me")]).toEqual(["/", "me"]);
});

it("shows what a name hides", () => {
	expect(shown("a\u202egnp.sh\n")).toBe("a\ufffdgnp.sh\ufffd");
	expect(shown("👩‍💻 résumé 漢字.txt")).toBe("👩‍💻 résumé 漢字.txt");
});

it("writes sizes short", () => {
	expect([0, 999, 1500, 25_400_000, 3e12].map(sizeText)).toEqual(["0 B", "999 B", "1.5 kB", "25 MB", "3.0 TB"]);
});

it("previews images of a reasonable size only", () => {
	const entry = (name: string, size = 1) => ({ name, size, folder: false, modified: 0 });
	expect([entry("a.JPG"), entry("a.svg"), entry("a.png", 1e9), entry("png")].map(hasPreview)).toEqual([true, false, false, false]);
});
