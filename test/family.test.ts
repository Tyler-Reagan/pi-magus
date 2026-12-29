import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { mergeEntries, relatedSessions } from "../lib/family.ts";
import { allBranches, liesOn, readBranches, readTurns, rowsOf } from "../lib/tree.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const message = (role: string, id: string, parentId: string | null, minute: number) => ({
	type: "message", id, parentId, timestamp: at(minute), message: { role, content: id },
});
const user = (id: string, parentId: string | null, minute: number) => message("user", id, parentId, minute);
const reply = (id: string, parentId: string, minute: number) => message("assistant", id, parentId, minute);

function sessions(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "pi-magus-family-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = (name: string) => join(dir, `${name}.jsonl`);
	const save = (name: string, minute: number, parent: string | undefined, entries: any[]) => {
		const header = { type: "session", id: name, timestamp: at(minute), parentSession: parent && path(parent) };
		writeFileSync(path(name), [header, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n");
	};
	const names = (name: string, parent?: string) =>
		relatedSessions(path(name), parent && path(parent), dir).map((s) => s.path.slice(dir.length + 1, -6));
	return { dir, path, save, names };
}

const base = [user("u1", null, 1), reply("a1", "u1", 2)];

test("forked sessions form the same tree from whichever one it is opened in", (t) => {
	const { dir, path, save } = sessions(t);
	const root = [...base, user("u2", "a1", 3), reply("a2", "u2", 4)];
	const fork = [...base, user("f1", "a1", 5), reply("b1", "f1", 6)];
	const nested = [...fork, user("n1", "b1", 9), reply("c1", "n1", 10)];
	const forkLater = [...fork, user("f2", "b1", 7), reply("b2", "f2", 8)];
	save("root", 0, undefined, root);
	save("fork", 5, "root", forkLater);
	save("nested", 9, "fork", nested);

	for (const [name, parent, entries] of [["root", undefined, root], ["fork", "root", forkLater], ["nested", "fork", nested]] as const) {
		const merged = mergeEntries([...entries], relatedSessions(path(name), parent && path(parent), dir));
		assert.deepEqual(
			rowsOf(readBranches(readTurns(merged).roots)).map((r) => r.prefix + r.branch.turns.map((x) => x.entry.id)),
			["u1,f1,n1", "├─ u2", "└─ f2"],
			name,
		);
	}
});

test("relatedSessions finds the whole family, oldest first, and nothing else", (t) => {
	const { save, names, path } = sessions(t);
	save("root", 0, undefined, base);
	save("b", 2, "root", base);
	save("a", 1, "root", base);
	save("stranger", 3, undefined, base);
	assert.deepEqual(names("b", "root"), ["root", "a"]);
	assert.deepEqual(names("root"), ["a", "b"]);
	assert.deepEqual(names("stranger"), []);

	rmSync(path("root"));
	assert.deepEqual(names("b", "root"), ["a"], "forks of a deleted session stay related");
});

test("a half-written or broken session file does not hide the others", (t) => {
	const { dir, path, save } = sessions(t);
	save("root", 0, undefined, base);
	save("fork", 5, "root", base);
	writeFileSync(path("broken"), "{nope");
	writeFileSync(path("empty"), "");
	writeFileSync(path("root"), `${JSON.stringify({ type: "session", id: "root" })}\n${JSON.stringify(base[0])}\n{"type":"mess`);
	const [root] = relatedSessions(path("fork"), path("root"), dir);
	assert.deepEqual([...root.ids], ["u1"]);
});

test("messages after a label that a fork rewrote with its old date stay attached", () => {
	const label = { type: "label", id: "l1", parentId: "a1", timestamp: at(0), targetId: "u1", label: "start" };
	const merged = mergeEntries([...base, label, user("u2", "l1", 5)], []);
	const top = readBranches(readTurns(merged).roots);
	assert.deepEqual(top.map((b) => b.turns.map((x) => x.entry.id)), [["u1", "u2"]]);
});

test("a fork whose every message lies on the branch you are on has not split off it", (t) => {
	const { dir, path, save } = sessions(t);
	const fork = [...base, user("u3", "a1", 5), reply("b1", "u3", 6)];
	save("root", 0, undefined, base);
	save("fork", 5, "root", fork);
	save("sibling", 6, "root", [user("s1", "a1", 7)]);
	save("other", 4, "root", [user("o1", "a1", 4)]);
	const merged = mergeEntries(fork, relatedSessions(path("fork"), path("root"), dir));
	const { roots, owner } = readTurns(merged);
	const here = allBranches(readBranches(roots)).find((b) => b.turns.some((x) => x.entry.id === "u3"))!;
	assert.ok(liesOn(owner, here, new Set(["u1", "a1"])), "root only has the shared history");
	assert.ok(liesOn(owner, here, new Set(["u1", "s1"])), "a fork that continues the shared line is still on it");
	assert.ok(!liesOn(owner, here, new Set(["u1", "o1"])), "a fork that went its own way is not");
});
