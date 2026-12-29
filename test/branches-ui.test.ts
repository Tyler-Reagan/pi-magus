import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { visibleWidth, type OverlayOptions } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import branchesExtension from "../extensions/branches.ts";
import { POPUP_OVERLAY, popupMaxLines } from "../lib/dialog.ts";

type Component = { render(width: number): string[]; handleInput(data: string): void };

const stamp = new Date().toISOString();
const user = (id: string, parentId: string | undefined, text: string) => ({
	type: "message",
	id,
	parentId,
	timestamp: stamp,
	message: { role: "user", content: text },
});
const assistant = (id: string, parentId: string, text: string) => ({
	type: "message",
	id,
	parentId,
	timestamp: stamp,
	message: { role: "assistant", content: [{ type: "text", text }] },
});

test("/branches tree renders within popup bounds, folds with arrows, and searches", async () => {
	const entries = [
		user("u1", undefined, "Root"),
		assistant("a1", "u1", "Root reply"),
		user("u2a", "a1", "Side"),
		assistant("a2a", "u2a", "Side reply"),
		user("u2b", "a1", "Main"),
		assistant("a2b", "u2b", "Main reply"),
	];
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	let command: ((args: string, ctx: ExtensionContext) => Promise<void>) | undefined;
	const fakePi = {
		on() {},
		registerCommand(name: string, def: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) {
			if (name === "branches") command = def.handler;
		},
		registerShortcut() {},
		setLabel() {},
	};
	branchesExtension(fakePi as unknown as ExtensionAPI);
	assert.ok(command);

	let component: Component | undefined;
	const finish: { resolve?: (value: unknown) => void } = {};
	const theme = {
		fg: (_token: string, text: string) => text,
		bg: (_token: string, text: string) => text,
		bold: (text: string) => text,
		underline: (text: string) => text,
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
		sessionManager: {
			getEntries: () => entries,
			getEntry: (id: string) => byId.get(id),
			getLabel: () => undefined,
			getLeafId: () => "a2a",
			getSessionFile: () => undefined,
		},
		ui: { custom, notify() {}, confirm: async () => true, editor: async () => undefined },
		isIdle: () => true,
	} as unknown as ExtensionContext;

	const running = command("", ctx);
	for (let i = 0; i < 20 && !component; i++) await new Promise((resolve) => setImmediate(resolve));
	assert.ok(component);

	const branchesOverlay: OverlayOptions = { ...POPUP_OVERLAY, width: "90%", maxHeight: "90%" };
	for (const width of [40, 80, 120]) {
		const lines = component.render(width);
		assert.ok(
			lines.length <= popupMaxLines(tui as never, branchesOverlay),
			`too many lines at ${width}: ${lines.length}`,
		);
		for (const line of lines) {
			assert.ok(visibleWidth(line) <= width, `line too wide at ${width}: ${visibleWidth(line)} ${JSON.stringify(line)}`);
		}
	}

	const initial = component.render(80).join("\n");
	assert.match(initial, /Root/);
	assert.match(initial, /Side/);
	assert.match(initial, /└─/);
	assert.match(initial, /tab preview/);
	assert.match(initial, /← parent/);
	assert.doesNotMatch(initial, /e last message|←→ fold|tab side|e end/);

	// Left folds the selected root branch, right opens it again and enters the child.
	component.handleInput("up");
	component.handleInput("\x1b[D");
	const folded = component.render(80).join("\n");
	assert.doesNotMatch(folded, /Side/);
	assert.match(folded, /→ expand/);
	component.handleInput("\x1b[C");
	const expanded = component.render(80).join("\n");
	assert.match(expanded, /Side/);
	assert.match(expanded, /← collapse/);
	assert.match(expanded, /→ first child/);
	component.handleInput("\x1b[C");
	const selected = component.render(80).join("\n").split("\n").find((line) => /›.*Side/.test(line));
	assert.ok(selected, "right arrow should move selection to the child branch");

	// Tab switches to the message pane, where only message controls are shown.
	component.handleInput("\t");
	const preview = component.render(80).join("\n");
	assert.match(preview, /tab branches/);
	assert.match(preview, /e last message/);
	assert.doesNotMatch(preview, /tab preview|r rename|← parent|← collapse|→ first child|\/ search/);
	component.handleInput("\t");

	// Search auto-expands matching branches and lands on matching items.
	component.handleInput("/");
	for (const ch of "side") component.handleInput(ch);
	const typing = component.render(80).join("\n");
	assert.match(typing, /Search: side/);
	assert.match(typing, /Side reply/);
	assert.doesNotMatch(typing, /Main reply/);
	assert.match(typing, /enter apply · esc cancel/);

	component.handleInput("enter");
	const searchedPreview = component.render(80).join("\n");
	assert.match(searchedPreview, /tab branches/);
	assert.match(searchedPreview, /esc clear search/);
	component.handleInput("\t");
	const searchedTree = component.render(80).join("\n");
	assert.match(searchedTree, /\/ edit search/);
	assert.match(searchedTree, /esc clear search/);
	assert.doesNotMatch(searchedTree, /→ expand|← parent|← collapse|→ first child/);
	component.handleInput("escape");
	component.handleInput("escape");
	await running;
});

test("/branches ignores entries from related fork session files", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-magus-branches-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const entries = [
		user("u1", undefined, "Root"),
		assistant("a1", "u1", "Root reply"),
	];
	const forkEntries = [
		...entries,
		user("f1", "a1", "Fork only"),
		assistant("f2", "f1", "Fork reply"),
	];
	const rootPath = join(dir, "root.jsonl");
	const forkPath = join(dir, "fork.jsonl");
	const header = (id: string, parentSession?: string) => ({ type: "session", id, timestamp: stamp, parentSession });
	writeFileSync(rootPath, [header("root"), ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n");
	writeFileSync(forkPath, [header("fork", rootPath), ...forkEntries].map((e) => JSON.stringify(e)).join("\n") + "\n");

	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	let command: ((args: string, ctx: ExtensionContext) => Promise<void>) | undefined;
	const fakePi = {
		on() {},
		registerCommand(name: string, def: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) {
			if (name === "branches") command = def.handler;
		},
		registerShortcut() {},
		setLabel() {},
	};
	branchesExtension(fakePi as unknown as ExtensionAPI);
	assert.ok(command);

	let component: Component | undefined;
	const finish: { resolve?: (value: unknown) => void } = {};
	const theme = {
		fg: (_token: string, text: string) => text,
		bg: (_token: string, text: string) => text,
		bold: (text: string) => text,
		underline: (text: string) => text,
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
		cwd: dir,
		sessionManager: {
			getEntries: () => entries,
			getEntry: (id: string) => byId.get(id),
			getLabel: () => undefined,
			getLeafId: () => "a1",
			getSessionFile: () => rootPath,
			getHeader: () => header("root"),
			getSessionDir: () => dir,
		},
		ui: { custom, notify() {}, confirm: async () => true, editor: async () => undefined },
		isIdle: () => true,
	} as unknown as ExtensionContext;

	const running = command("", ctx);
	for (let i = 0; i < 20 && !component; i++) await new Promise((resolve) => setImmediate(resolve));
	assert.ok(component);

	const rendered = component.render(80).join("\n");
	assert.match(rendered, /Root/);
	assert.doesNotMatch(rendered, /Fork only/);
	component.handleInput("escape");
	await running;
});
