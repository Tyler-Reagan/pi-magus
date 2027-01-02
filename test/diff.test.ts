import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import diffExtension from "../extensions/diff.ts";
import { popupMaxLines } from "../lib/dialog.ts";

type Component = { render(width: number): string[]; handleInput(data: string): void };

function setup(statusOut: string, existing: string[] = []) {
	let command: ((args: string, ctx: ExtensionContext) => Promise<void>) | undefined;
	let rexArgs: string[] | undefined;
	const notices: string[] = [];
	const fakePi = {
		on() {},
		registerCommand(name: string, def: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) {
			if (name === "diff") command = def.handler;
		},
		exec: async (cmd: string, args: string[]) => {
			if (cmd === "rex") {
				rexArgs = args;
				return { code: 0, stdout: "", stderr: "" };
			}
			if (args[0] === "rev-parse") return { code: 0, stdout: "", stderr: "" };
			if (args[0] === "ls-files") return { code: 0, stdout: "a.txt\0b.txt\0", stderr: "" };
			if (args[0] === "status") return { code: 0, stdout: statusOut, stderr: "" };
			return { code: 1, stdout: "", stderr: "unexpected git call" };
		},
	};
	diffExtension(fakePi as unknown as ExtensionAPI);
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
			({
				"tui.select.cancel": "\x1b",
				"tui.select.up": "up",
				"tui.select.down": "down",
				"tui.select.pageUp": "pageUp",
				"tui.select.pageDown": "pageDown",
				"tui.select.confirm": "enter",
			})[action] === data,
	};
	const tui = { terminal: { rows: 24, columns: 80 }, requestRender() {} };
	const custom = async (
		factory: (tui: unknown, theme: unknown, keys: unknown, done: (value: unknown) => void) => Component | Promise<Component>,
	) => {
		const promise = new Promise((resolve) => {
			finish.resolve = resolve;
		});
		component = await factory(tui, theme, keys, (value) => finish.resolve?.(value));
		return promise;
	};
	const cwd = mkdtempSync(join(tmpdir(), "diff-"));
	for (const name of existing) writeFileSync(join(cwd, name), "x");
	const ctx = {
		mode: "tui",
		cwd,
		sessionManager: { getBranch: () => [] },
		ui: { custom, notify: (message: string) => notices.push(message) },
	} as unknown as ExtensionContext;
	const run = async (inputs: string[] = []) => {
		const previousBlock = process.env.REX_BLOCK;
		process.env.REX_BLOCK = "session-block";
		try {
			const running = command!("", ctx);
			for (let i = 0; i < 20 && !component; i++) await new Promise((resolve) => setImmediate(resolve));
			for (const input of inputs) component?.handleInput(input);
			await running;
		} finally {
			if (previousBlock === undefined) delete process.env.REX_BLOCK;
			else process.env.REX_BLOCK = previousBlock;
		}
		return { component, tui, cwd };
	};
	return { run, rexArgs: () => rexArgs, notices };
}

test("/diff lists only changed files and opens the selected file", async () => {
	const { run, rexArgs } = setup(" M a.txt\0", ["a.txt"]);
	const { component, cwd: componentCwd } = await run(["down", "enter"]);
	assert.ok(component);
	// Whole diff first row; second row is the changed file.
	const screen = component.render(80).join("\n");
	assert.match(screen, /All changes \(1\)/);
	assert.doesNotMatch(screen, /b\.txt/);
	assert.ok(rexArgs());
	assert.ok(rexArgs()!.slice(-3).join(" ").endsWith("leaf diff " + join(componentCwd, "a.txt")));
});

test("/diff opens the whole diff for All changes and for deleted files", async () => {
	const all = setup(" M a.txt\0", ["a.txt"]);
	await all.run(["enter"]);
	assert.deepEqual(all.rexArgs()!.slice(-2), ["leaf", "diff"]);

	const deleted = setup(" D a.txt\0");
	await deleted.run(["down", "enter"]);
	assert.deepEqual(deleted.rexArgs()!.slice(-2), ["leaf", "diff"]);
});

test("/diff reports a clean tree without opening a picker", async () => {
	const { run, notices, rexArgs } = setup("");
	await run();
	assert.deepEqual(notices, ["Working tree clean."]);
	assert.equal(rexArgs(), undefined);
});

test("/diff picker stays within width and height", async () => {
	const lines = Array.from({ length: 40 }, (_, i) => ` M f${i}.txt\0`).join("");
	const { run } = setup(lines);
	const { component, tui } = await run(["\x1b"]);
	assert.ok(component);
	for (const width of [40, 80]) {
		const rendered = component.render(width);
		assert.ok(rendered.length <= popupMaxLines(tui as never));
		for (const line of rendered) assert.ok(visibleWidth(line) <= width);
	}
});
