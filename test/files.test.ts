import assert from "node:assert/strict";
import test from "node:test";
import { addMention, displayPath, mergeFiles, parseStatus, toolPaths } from "../lib/files.ts";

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
