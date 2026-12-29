import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	findConflicts,
	formatShortcut,
	getShortcut,
	getShortcutViews,
	parseShortcut,
	setShortcut,
} from "../lib/shortcuts.ts";

test("parseShortcut normalizes aliases and Cmd to Pi's super", () => {
	assert.deepEqual(parseShortcut("Cmd+Shift+O"), { ok: true, key: "super+shift+o" });
	assert.deepEqual(parseShortcut("shift+command+o"), { ok: true, key: "super+shift+o" });
	assert.deepEqual(parseShortcut("control+opt+esc"), { ok: true, key: "ctrl+alt+escape" });
	assert.equal(formatShortcut("super+shift+o"), "Cmd+Shift+O");
	assert.equal(formatShortcut("super+alt+escape"), "Cmd+Alt+Esc");
	assert.equal(formatShortcut("super+shift+pageup"), "Cmd+Shift+PageUp");
	assert.equal(formatShortcut("f5"), "F5");
});

test("parseShortcut rejects unusable or malformed shortcuts", () => {
	assert.equal(parseShortcut("o").ok, false);
	assert.equal(parseShortcut("shift+o").ok, false);
	assert.equal(parseShortcut("ctrl+ctrl+o").ok, false);
	assert.equal(parseShortcut("ctrl+").ok, false);
	assert.equal(parseShortcut("hyper+o").ok, false);
	assert.equal(parseShortcut("ctrl+notakey").ok, false);
});

test("parseShortcut rejects prototype names but accepts control bindings", () => {
	assert.equal(parseShortcut("constructor+f5").ok, false);
	assert.equal(parseShortcut("__proto__+f5").ok, false);
	assert.deepEqual(parseShortcut("ctrl+f5"), { ok: true, key: "ctrl+f5" });
});

test("reads existing web and todo configs and writes back preserving other settings", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-magus-shortcuts-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const agent = join(dir, "agent");
	const xdg = join(dir, "xdg");
	process.env.PI_CODING_AGENT_DIR = agent;
	process.env.XDG_CONFIG_HOME = xdg;

	mkdirSync(agent, { recursive: true });
	mkdirSync(join(xdg, "rpiv-todo"), { recursive: true });
	writeFileSync(join(agent, "web-search.json"), JSON.stringify({
		shortcuts: { curate: "super+shift+b", activity: "super+shift+j" },
		extra: true,
	}));
	writeFileSync(join(agent, "pi-magus-shortcuts.json"), JSON.stringify({ extra: 1 }));
	writeFileSync(join(xdg, "rpiv-todo", "config.json"), JSON.stringify({ collapseKey: "super+shift+l", mpg: 7 }));

	const keys = Object.fromEntries(getShortcutViews().map((view) => [view.id, view.key]));
	assert.equal(keys["files.open"], "super+shift+o");
	assert.equal(keys["websearch.curate"], "super+shift+b");
	assert.equal(keys["websearch.activity"], "super+shift+j");
	assert.equal(keys["todo.collapse"], "super+shift+l");

	setShortcut("files.open", "Cmd+Shift+X");
	const own = JSON.parse(readFileSync(join(agent, "pi-magus-shortcuts.json"), "utf-8"));
	assert.equal(own.extra, 1);
	assert.equal(own.shortcuts["files.open"], "Cmd+Shift+X");
	assert.equal(getShortcut("files.open"), "super+shift+x");

	setShortcut("websearch.curate", "Cmd+Shift+9");
	const web = JSON.parse(readFileSync(join(agent, "web-search.json"), "utf-8"));
	assert.equal(web.extra, true);
	assert.equal(web.shortcuts.curate, "super+shift+9");
	assert.equal(web.shortcuts.activity, "super+shift+j");

	setShortcut("websearch.activity", "cmd+alt+j");
	const web2 = JSON.parse(readFileSync(join(agent, "web-search.json"), "utf-8"));
	assert.equal(web2.shortcuts.activity, "super+alt+j");

	setShortcut("todo.collapse", "super+shift+k");
	const todo = JSON.parse(readFileSync(join(xdg, "rpiv-todo", "config.json"), "utf-8"));
	assert.equal(todo.mpg, 7);
	assert.equal(todo.collapseKey, "super+shift+k");
});

test("invalid JSON is reported and never overwritten", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-magus-shortcuts-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
	process.env.XDG_CONFIG_HOME = join(dir, "xdg");
	mkdirSync(join(dir, "agent"), { recursive: true });
	const path = join(dir, "agent", "web-search.json");
	writeFileSync(path, "{bad json");

	assert.throws(() => setShortcut("websearch.curate", "Cmd+Shift+B"));
	assert.equal(readFileSync(path, "utf-8"), "{bad json");
	assert.equal(getShortcut("websearch.curate"), "super+shift+b");
});

test("findConflicts reports other extension and built-in shortcuts but not itself", () => {
	const views = getShortcutViews();
	const builtins = [{ action: "app.test", description: "A built-in action", keys: ["super+shift+e"] }];
	const all = findConflicts("files.open", "Cmd+Shift+E", views, builtins);
	assert.ok(all.includes("Open last changed file (Cmd+Shift+E)"));
	assert.ok(all.includes("Files picker: edit in editor (Cmd+Shift+E)"));
	assert.ok(all.includes("Pi: A built-in action"));

	const self = findConflicts("edit.open", "Cmd+Shift+E", views, [{ action: "app.test", description: "Only builtin", keys: ["super+shift+e"] }]);
	assert.ok(!self.includes("Open last changed file (Cmd+Shift+E)"));
	assert.ok(self.includes("Files picker: edit in editor (Cmd+Shift+E)"));

	assert.deepEqual(findConflicts("files.open", "Cmd+Alt+9", views, builtins), []);
});
