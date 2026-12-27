import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { completePaths, parseTarget, splitArgs } from "../lib/rex-edit.ts";

test("parseTarget reads an optional line and column suffix", () => {
	assert.deepEqual(parseTarget("a/b.ts:42:7", "/p"), { path: "/p/a/b.ts", line: 42 });
	assert.deepEqual(parseTarget("/abs/b.ts", "/p"), { path: "/abs/b.ts" });
});

test("splitArgs opens the file beside the block with the editor and line", () => {
	const args = splitArgs("blk", "/p", "code -w", { path: "/p/a.ts", line: 3 });
	assert.deepEqual(args.slice(args.indexOf("--") + 1), ["code", "-w", "+3", "/p/a.ts"]);
	assert.equal(args[args.indexOf("-b") + 1], "blk");
});

test("completePaths lists matching entries, dirs first, hiding dotfiles and node_modules", () => {
	const root = mkdtempSync(join(tmpdir(), "edit-"));
	mkdirSync(join(root, "src"));
	mkdirSync(join(root, "node_modules"));
	writeFileSync(join(root, "src", "a.ts"), "");
	writeFileSync(join(root, "README.md"), "");
	writeFileSync(join(root, ".env"), "");
	assert.deepEqual(completePaths("", root), ["src/", "README.md"]);
	assert.deepEqual(completePaths("src/", root), ["src/a.ts"]);
	assert.deepEqual(completePaths(".", root), ["../", ".env"]);
	assert.deepEqual(completePaths("nope/", root), []);
	assert.deepEqual(completePaths("src/a.ts:4", root), []);
});

test("~, .. and absolute paths work for parsing and completion", () => {
	assert.deepEqual(parseTarget("~/x.ts:2", "/p"), { path: join(homedir(), "x.ts"), line: 2 });
	assert.equal(parseTarget("../x.ts", "/p/q").path, "/p/x.ts");
	assert.deepEqual(completePaths("~", "/nowhere"), ["~/"]);
	assert.ok(completePaths("~/", "/nowhere").length > 0);
	const root = mkdtempSync(join(tmpdir(), "edit-"));
	mkdirSync(join(root, "a"));
	mkdirSync(join(root, "b"));
	assert.deepEqual(completePaths("..", join(root, "a")), ["../"]);
	assert.deepEqual(completePaths("../", join(root, "a")), ["../a/", "../b/"]);
	assert.deepEqual(completePaths(root + "/b", "/nowhere"), [root + "/b/"]);
});
