import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isOpenElsewhere, markOpen } from "../lib/open-sessions.ts";

test("only a session open in another running process counts as open elsewhere", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-magus-open-"));
	const dir = join(root, "open");
	const other = spawn("sleep", ["30"]);
	t.after(() => {
		other.kill();
		rmSync(root, { recursive: true, force: true });
	});
	assert.equal(isOpenElsewhere(dir, "/s/a.jsonl"), false, "nothing recorded");

	markOpen(dir, "/s/a.jsonl");
	assert.equal(isOpenElsewhere(dir, "/s/a.jsonl"), false, "open here");

	markOpen(dir, "/s/a.jsonl", spawnSync("true").pid);
	assert.equal(isOpenElsewhere(dir, "/s/a.jsonl"), false, "left by a crashed process");

	markOpen(dir, "/s/a.jsonl", other.pid);
	assert.equal(isOpenElsewhere(dir, "/s/a.jsonl"), true);
	assert.equal(isOpenElsewhere(dir, "/s/b.jsonl"), false);

	markOpen(dir, "/s/b.jsonl", other.pid);
	assert.equal(isOpenElsewhere(dir, "/s/a.jsonl"), false, "it moved to another session");

	markOpen(dir, undefined, other.pid);
	assert.equal(isOpenElsewhere(dir, "/s/b.jsonl"), false, "it closed");
});
