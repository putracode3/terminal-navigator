import { describe, it, expect } from "vitest";
import { joinWrappedParagraphs as j } from "./copy-paragraph";

describe("joinWrappedParagraphs", () => {
	it("joins a hard-wrapped, indented paragraph into one line (the reported case)", () => {
		const src = [
			"  Cara kerja copy di app ini. Copy memakai term.getSelection() dari xterm.js. xterm hanya menggabungkan",
			"  dua baris menjadi satu paragraf kalau baris kedua punya flag isWrapped. Flag itu hanya muncul kalau",
			"  teks melewati tepi kanan pane.",
		].join("\n");
		expect(j(src)).toBe(
			"Cara kerja copy di app ini. Copy memakai term.getSelection() dari xterm.js. xterm hanya menggabungkan dua baris menjadi satu paragraf kalau baris kedua punya flag isWrapped. Flag itu hanya muncul kalau teks melewati tepi kanan pane.",
		);
	});

	it("keeps blank lines as paragraph breaks", () => {
		expect(j("aaa\nbbb\n\nccc\nddd")).toBe("aaa bbb\n\nccc ddd");
	});

	it("does not join list items, but joins a list item's wrapped continuation", () => {
		expect(j("- satu yang panjang\n  lanjutan\n- dua\n1. tiga")).toBe("- satu yang panjang lanjutan\n- dua\n1. tiga");
	});

	it("leaves fenced code and deeper-indented blocks line-for-line", () => {
		expect(j("intro\n```\na\n  b\n```\nsetelah")).toBe("intro\n```\na\n  b\n```\nsetelah");
		expect(j("kalimat\n    kode()\n    lagi()")).toBe("kalimat\n    kode()\n    lagi()");
	});

	it("leaves headings, quotes, tables and prompts alone", () => {
		expect(j("# Judul\nisi satu\nisi dua\n> kutip\n| a | b |\n$ ls")).toBe("# Judul\nisi satu isi dua\n> kutip\n| a | b |\n$ ls");
	});

	it("re-joins a word split at a hyphen without adding a space, but not a dash before a capital or digit", () => {
		expect(j("kata-\nkata lain")).toBe("kata-kata lain");
		expect(j("ini -\nitu")).toBe("ini - itu");
		expect(j("pilih opsi-\nA atau B")).toBe("pilih opsi- A atau B");
	});

	it("joins CJK rows without inserting a space", () => {
		expect(j("これは長い\n文章です")).toBe("これは長い文章です");
		expect(j("日本語 text\nmore")).toBe("日本語 text more");
	});

	it("normalises CRLF, trims trailing spaces, and is a no-op on a single line", () => {
		expect(j("a  \r\nb")).toBe("a b");
		expect(j("satu baris")).toBe("satu baris");
		expect(j("")).toBe("");
	});
});
