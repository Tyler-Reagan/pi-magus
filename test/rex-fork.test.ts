import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import rexFork from "../extensions/rex-fork.ts";

const stamp = new Date().toISOString();
const message = (role: string, id: string, parentId: string | null, text: string) => ({
	type: "message", id, parentId, timestamp: stamp, message: { role, content: [{ type: "text", text }] },
});

/** "go" is sent twice, and a side branch hangs off the first reply. */
const entries = [
	message("user", "u1", null, "start"),
	message("assistant", "a1", "u1", "one"),
	message("user", "s1", "a1", "side"),
	message("user", "u2", "a1", "go"),
	message("assistant", "a2", "u2", "two"),
	message("user", "u3", "a2", "go"),
	message("assistant", "a3", "u3", "three"),
];

function setup(t: TestContext, pick?: (options: string[]) => string) {
	const dir = mkdtempSync(join(tmpdir(), "pi-magus-fork-"));
	process.env.REX_BLOCK = "b1";
	t.after(() => {
		rmSync(dir, { recursive: true, force: true });
		delete process.env.REX_BLOCK;
	});
	const file = join(dir, "source.jsonl");
	const header = { type: "session", version: 3, id: "source", timestamp: stamp, cwd: dir };
	writeFileSync(file, [header, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n");

	const commands: Record<string, (args: string, ctx: unknown) => Promise<void>> = {};
	const splits: string[][] = [];
	const notices: string[] = [];
	rexFork({
		on() {},
		registerCommand: (name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
			commands[name] = def.handler;
		},
		exec: async (_cmd: string, args: string[]) => {
			splits.push(args);
			return { code: 0, stdout: "", stderr: "" };
		},
	} as unknown as ExtensionAPI);
	const ctx = {
		cwd: dir,
		sessionManager: SessionManager.open(file, dir),
		ui: { notify: (m: string) => notices.push(m), select: async (_title: string, options: string[]) => pick?.(options) },
	};
	const run = (name: string, args = "") => commands[name](args, ctx);
	const opened = () => {
		const args = splits[0];
		const copy = SessionManager.open(args.at(-1)!, dir);
		return {
			direction: args.find((a) => a.startsWith("--split=")),
			prefill: args.find((a) => a.startsWith("PI_MAGUS_PREFILL="))?.slice("PI_MAGUS_PREFILL=".length),
			ids: copy.getEntries().map((e) => e.id),
			parent: copy.getHeader()?.parentSession,
		};
	};
	return { file, run, opened, splits, notices };
}

test("/clone-split copies the active branch, not the side branch", async (t) => {
	const s = setup(t);
	await s.run("clone-split", "d");
	assert.deepEqual(s.opened(), {
		direction: "--split=below", prefill: undefined, ids: ["u1", "a1", "u2", "a2", "u3", "a3"], parent: s.file,
	});
});

test("/fork-split copies the history before the chosen message and prefills it", async (t) => {
	// the older of the two "go" messages
	const s = setup(t, (options) => options.filter((o) => o.endsWith("go"))[1]);
	await s.run("fork-split");
	assert.deepEqual(s.opened(), { direction: "--split=right", prefill: "go", ids: ["u1", "a1"], parent: s.file });
});

test("/fork-split before the first message opens an empty session still linked to its parent", async (t) => {
	const s = setup(t, (options) => options.at(-1)!);
	await s.run("fork-split", "left");
	assert.deepEqual(s.opened(), { direction: "--split=left", prefill: "start", ids: [], parent: s.file });
});

test("anything but a direction opens nothing and shows the usage", async (t) => {
	const s = setup(t);
	for (const args of ["write it down", "toString"]) await s.run("clone-split", args);
	assert.equal(s.splits.length, 0);
	assert.deepEqual(s.notices, Array(2).fill("Usage: /clone-split [r|l|u|d]"));
});
