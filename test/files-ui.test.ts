import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import filesExtension from "../extensions/files.ts";
import { popupMaxLines } from "../lib/dialog.ts";

type Component = { render(width: number): string[]; handleInput(data: string): void };

test("/files picker renders a directory tree within width and popup height", async () => {
	let command: ((args: string, ctx: ExtensionContext) => Promise<void>) | undefined;
	const fakePi = {
		on() {},
		registerCommand(name: string, def: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) {
			if (name === "files") command = def.handler;
		},
		registerShortcut() {},
		exec: async (_cmd: string, args: string[]) => {
			if (args[0] === "rev-parse") return { code: 0, stdout: "", stderr: "" };
			if (args[0] === "ls-files")
				return {
					code: 0,
					stdout: "README.md\0src/app.ts\0src/lib/files.ts\0src/lib/nested/tree.ts\0docs/guide.md\0",
					stderr: "",
				};
			if (args[0] === "status")
				return { code: 0, stdout: " M src/app.ts\0?? src/lib/files.ts\0", stderr: "" };
			return { code: 1, stdout: "", stderr: "unexpected git call" };
		},
	};
	filesExtension(fakePi as unknown as ExtensionAPI);
	assert.ok(command);

	let component: Component | undefined;
	const finish: { resolve?: (value: unknown) => void } = {};
	const theme = {
		fg: (_token: string, text: string) => text,
		bg: (_token: string, text: string) => text,
		bold: (text: string) => text,
	};
	const keys = {
		matches: (data: string, action: string) =>
			action === "tui.select.cancel"
				? data === "escape" || data === "\x1b"
				: ({
						"tui.select.up": "up",
						"tui.select.down": "down",
						"tui.select.pageUp": "pageUp",
						"tui.select.pageDown": "pageDown",
						"tui.select.confirm": "enter",
					})[action] === data,
	};
	const tui = { terminal: { rows: 24, columns: 80 }, requestRender() {} };
	const custom = async (
		factory: (
			tui: unknown,
			theme: unknown,
			keys: unknown,
			done: (value: unknown) => void,
		) => Component | Promise<Component>,
	) => {
		const promise = new Promise((resolve) => {
			finish.resolve = resolve;
		});
		component = await factory(tui, theme, keys, (value) => finish.resolve?.(value));
		return promise;
	};
	const ctx = {
		mode: "tui",
		cwd: "/repo",
		sessionManager: { getBranch: () => [] },
		ui: {
			custom,
			notify() {},
			getEditorText: () => "",
			setEditorText() {},
		},
	} as unknown as ExtensionContext;

	const running = command("", ctx);
	for (let i = 0; i < 20 && !component; i++) await new Promise((resolve) => setImmediate(resolve));
	assert.ok(component);

	for (const width of [40, 80, 120]) {
		const lines = component.render(width);
		assert.ok(lines.length <= popupMaxLines(tui as never), `too many lines at ${width}: ${lines.length}`);
		for (const line of lines) {
			assert.ok(visibleWidth(line) <= width, `line too wide at ${width}: ${visibleWidth(line)} ${JSON.stringify(line)}`);
		}
	}
	const initial = component.render(80).join("\n");
	assert.match(initial, /src/);
	assert.match(initial, /lib/);
	assert.match(initial, /files\.ts/);
	assert.match(initial, /app\.ts/);

	// Left arrow folds the selected open folder; right opens it again.
	component.handleInput("\x1b[D");
	const folded = component.render(80).join("\n");
	assert.doesNotMatch(folded, /files\.ts/);
	component.handleInput("\x1b[C");
	assert.match(component.render(80).join("\n"), /files\.ts/);

	// Typing filters the tree and lands selection on a file, not its parent folder.
	component.handleInput("g");
	component.handleInput("u");
	component.handleInput("i");
	component.handleInput("d");
	const filtered = component.render(80).join("\n");
	assert.match(filtered, /guide\.md/);
	assert.doesNotMatch(filtered, /app\.ts/);

	component.handleInput("\x1b");
	await running;
});

test("/files opens a path in Rex with the session cwd", async () => {
	const sessionCwd = mkdtempSync(join(tmpdir(), "files-session-"));
	assert.notEqual(sessionCwd, process.cwd());
	const file = join(sessionCwd, "only-here.txt");
	writeFileSync(file, "content");
	let command: ((args: string, ctx: ExtensionContext) => Promise<void>) | undefined;
	let sessionStart: ((event: unknown, ctx: ExtensionContext) => void) | undefined;
	let rexArgs: string[] | undefined;
	const fakePi = {
		on(event: string, handler: (event: unknown, ctx: ExtensionContext) => void) {
			if (event === "session_start") sessionStart = handler;
		},
		registerCommand(name: string, def: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) {
			if (name === "files") command = def.handler;
		},
		registerShortcut() {},
		exec: async (_cmd: string, args: string[]) => {
			rexArgs = args;
			return { code: 0, stdout: "", stderr: "" };
		},
	};
	filesExtension(fakePi as unknown as ExtensionAPI);
	assert.ok(command);
	const ctx = {
		mode: "tui",
		cwd: sessionCwd,
		ui: { notify() {} },
	} as unknown as ExtensionContext;
	sessionStart?.({}, ctx);
	const previousBlock = process.env.REX_BLOCK;
	process.env.REX_BLOCK = "session-block";
	try {
		await command("only-here.txt", ctx);
	} finally {
		if (previousBlock === undefined) delete process.env.REX_BLOCK;
		else process.env.REX_BLOCK = previousBlock;
	}
	assert.ok(rexArgs);
	assert.equal(rexArgs[rexArgs.indexOf("-c") + 1], sessionCwd);
	assert.equal(rexArgs.at(-1), file);
});
