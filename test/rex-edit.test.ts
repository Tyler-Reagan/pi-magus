import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { completePaths, parseTarget, splitArgs } from "../lib/rex-edit.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import rexEditExtension from "../extensions/rex-edit.ts";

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

test("/edit records tool paths and completes them relative to the session cwd", () => {
	const sessionCwd = mkdtempSync(join(tmpdir(), "edit-session-"));
	assert.notEqual(sessionCwd, process.cwd());
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	let completions: ((prefix: string) => Array<{ value: string; label: string }> | null) | undefined;
	const fakePi = {
		on: (event: string, handler: (...args: unknown[]) => unknown) => handlers.set(event, handler),
		registerCommand: (name: string, command: { getArgumentCompletions?: typeof completions }) => {
			if (name === "edit") completions = command.getArgumentCompletions;
		},
		registerShortcut() {},
	};
	rexEditExtension(fakePi as unknown as ExtensionAPI);
	const ctx = { cwd: sessionCwd, hasUI: false } as ExtensionContext;
	handlers.get("session_start")?.({}, ctx);
	handlers.get("tool_result")?.({
		isError: false,
		toolName: "write",
		input: { path: "changed.ts" },
		details: {},
	});
	assert.ok(completions);
	assert.deepEqual(completions("changed")?.map(({ value }) => value), ["changed.ts"]);
});

test("terminal input replays only active path completion keys that the menu consumed", async () => {
	let inputHandler: ((data: string) => unknown) | undefined;
	let editorText = "";
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const fakePi = {
		on: (event: string, handler: (...args: unknown[]) => unknown) => handlers.set(event, handler),
		registerCommand() {},
		registerShortcut() {},
	};
	rexEditExtension(fakePi as unknown as ExtensionAPI);
	const ctx = {
		cwd: process.cwd(),
		hasUI: true,
		ui: {
			onTerminalInput: (handler: (data: string) => unknown) => {
				inputHandler = handler;
				return () => {};
			},
			getEditorText: () => editorText,
		},
	} as unknown as ExtensionContext;
	handlers.get("session_start")?.({}, ctx);
	assert.ok(inputHandler);

	const ownEmit = Object.getOwnPropertyDescriptor(process.stdin, "emit");
	const emitted: string[] = [];
	Object.defineProperty(process.stdin, "emit", {
		configurable: true,
		value: (event: string, data: unknown) => {
			if (event === "data") emitted.push(String(data));
			return true;
		},
	});
	const finishReplay = () => new Promise((resolve) => setTimeout(resolve, 5));
	try {
		editorText = "/edit src";
		inputHandler("\t");
		editorText = "/edit src/";
		await finishReplay();
		assert.deepEqual(emitted, ["\t"]);

		editorText = "/edit file";
		inputHandler("\t");
		editorText = "/edit file.ts";
		await finishReplay();
		assert.deepEqual(emitted, ["\t"]);

		editorText = "/other src";
		inputHandler("\t");
		editorText = "/other src/";
		await finishReplay();
		assert.deepEqual(emitted, ["\t"]);

		editorText = "/files src";
		inputHandler("\r");
		editorText = "/files src/";
		await finishReplay();
		assert.deepEqual(emitted, ["\t", "\r"]);
	} finally {
		if (ownEmit) Object.defineProperty(process.stdin, "emit", ownEmit);
		else Reflect.deleteProperty(process.stdin, "emit");
	}
});
