import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
	addMention,
	buildFileTree,
	displayPath,
	fileIcon,
	folderIcon,
	mergeFiles,
	parseStatus,
	statusMeta,
	toolPaths,
} from "../lib/files.ts";

test("parseStatus keeps the new path of a rename and the entries after it", () => {
	const out = "R  new name.ts\0old.ts\0 D gone.ts\0M  staged.ts\0?? n.ts\0";
	assert.deepEqual([...parseStatus(out, "/r")], [
		["/r/new name.ts", "R "],
		["/r/gone.ts", " D"],
		["/r/staged.ts", "M "],
		["/r/n.ts", "??"],
	]);
	assert.equal(parseStatus("", "/r").size, 0);
});

test("toolPaths lists tool call paths latest first, once each", () => {
	const call = (path?: unknown) => ({
		type: "message",
		message: { role: "assistant", content: [{ type: "text", text: "/not/this" }, { type: "toolCall", arguments: { path } }] },
	});
	const entries = [call("a.ts"), call("/out/doc.pdf"), call(undefined), { type: "compaction" }, call("a.ts"),
		{ type: "message", message: { role: "user", content: "hi" } }];
	assert.deepEqual(toolPaths(entries, "/r"), ["/r/a.ts", "/out/doc.pdf"]);
});

test("mergeFiles puts changed files first, then touched by recency, then the rest", () => {
	const status = new Map([["/r/z.ts", " M"], ["/r/gone.ts", " D"]]);
	const files = mergeFiles(["/r/b.ts", "/r/a.ts", "/r/z.ts", "/r/t.ts"], status, ["/out/doc.pdf", "/r/t.ts", "/r/z.ts"]);
	assert.deepEqual(files.map((f) => f.path), ["/r/z.ts", "/r/gone.ts", "/out/doc.pdf", "/r/t.ts", "/r/a.ts", "/r/b.ts"]);
	assert.equal(files[0].status, " M");
});

test("displayPath is relative inside cwd and absolute outside", () => {
	assert.equal(displayPath("/r/src/a.ts", "/r"), "src/a.ts");
	assert.equal(displayPath("/r/..notes", "/r"), "..notes");
	assert.equal(displayPath("/out/a.ts", "/r"), "/out/a.ts");
});

test("addMention separates from existing text and quotes spaces", () => {
	assert.equal(addMention("", "a.ts"), "@a.ts ");
	assert.equal(addMention("see", "my doc.pdf"), 'see @"my doc.pdf" ');
	assert.equal(addMention("see ", "a.ts"), "see @a.ts ");
});

test("statusMeta maps porcelain states to a badge letter, label, icon and color", () => {
	assert.equal(statusMeta(undefined), undefined);
	assert.equal(statusMeta("  "), undefined);
	assert.equal(statusMeta("!!"), undefined);
	const cases: Array<[string, string, string, string]> = [
		[" M", "M", "modified", "warning"],
		["MM", "M", "modified", "warning"],
		["M ", "M", "modified", "warning"],
		["A ", "A", "added", "success"],
		["AM", "A", "added", "success"],
		[" D", "D", "deleted", "error"],
		["D ", "D", "deleted", "error"],
		["R ", "R", "renamed", "accent"],
		["C ", "R", "renamed", "accent"],
		["??", "?", "untracked", "muted"],
		["UU", "!", "conflict", "warning"],
		["UD", "!", "conflict", "warning"],
	];
	for (const [status, letter, label, color] of cases) {
		const meta = statusMeta(status)!;
		assert.equal(meta.letter, letter);
		assert.equal(meta.label, label);
		assert.equal(meta.color, color);
		assert.ok(visibleWidth(meta.icon) > 0);
	}
});

test("fileIcon stays empty without Nerd Fonts and maps file types when enabled", () => {
	assert.equal(fileIcon("src/a.ts", false), "");
	assert.equal(fileIcon("src/a.ts", true), "\uF121");
	assert.equal(fileIcon("README.md", true), "\uF15C");
	assert.equal(fileIcon("img/pic.png", true), "\uF1C5");
	assert.equal(fileIcon(".gitignore", true), "\uF013");
	assert.equal(fileIcon("Makefile", true), "\uF016");
});

test("folderIcon is empty without Nerd Fonts and changes when open", () => {
	assert.equal(folderIcon(false, false), "");
	assert.ok(visibleWidth(folderIcon(false, true)) > 0);
	assert.notEqual(folderIcon(false, true), folderIcon(true, true));
});

test("buildFileTree groups nested paths, keeps priority, and counts changes", () => {
	const tree = buildFileTree(
		[
			{ path: "/r/src/lib/files.ts", status: " M" },
			{ path: "/r/src/app.ts" },
			{ path: "/out/doc.pdf" },
			{ path: "/r/README.md", status: "??" },
			{ path: "/r/docs/guide.md" },
		],
		"/r",
	);
	assert.equal(tree.changed, 2);
	assert.deepEqual(tree.files.map((file) => file.path), ["/r/README.md"]);
	assert.deepEqual(tree.dirs.map((dir) => dir.name), ["src", "/", "docs"]);
	const src = tree.dirs[0]!;
	assert.equal(src.id, "src");
	assert.equal(src.changed, 1);
	assert.deepEqual(src.dirs.map((dir) => dir.name), ["lib"]);
	assert.equal(src.dirs[0]!.id, "src/lib");
	assert.equal(src.dirs[0]!.changed, 1);
	assert.deepEqual(src.files.map((file) => file.path), ["/r/src/app.ts"]);
	const external = tree.dirs[1]!;
	assert.equal(external.id, "/");
	assert.equal(external.dirs[0]!.id, "/out");
	assert.equal(external.dirs[0]!.dirs.length, 0);
});
