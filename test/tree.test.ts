import assert from "node:assert/strict";
import test from "node:test";
import { allBranches, branchIcon, defaultCollapsed, readBranches, readTurns, rowsOf } from "../lib/tree.ts";

const stamp = "2026-01-01T00:00:00.000Z";
const user = (id: string, parentId?: string) => ({
  type: "message",
  id,
  parentId,
  timestamp: stamp,
  message: { role: "user", content: id },
});
const assistant = (id: string, parentId?: string) => ({
  type: "message",
  id,
  parentId,
  timestamp: stamp,
  message: { role: "assistant", content: [{ type: "text", text: id }] },
});

const turnsOf = (entries: any[]) => readTurns(entries);
const turnIds = (branch: { turns: { entry: { id: string } }[] }) => branch.turns.map((t) => t.entry.id);

test("linear conversation is one branch with turns in order", () => {
  const entries = [user("u1"), assistant("a1", "u1"), user("u2", "a1"), assistant("a2", "u2")];
  const { roots } = turnsOf(entries);
  const top = readBranches(roots);
  assert.equal(top.length, 1);
  const branch = top[0];
  assert.deepEqual(turnIds(branch), ["u1", "u2"]);
  assert.equal(branch.id, "u1");
  assert.equal(branch.parent, undefined);
  assert.equal(branch.splitIndex, undefined);
  assert.equal(branch.turns[1].entry.parentId, "a1");
  assert.equal(branch.latest, 3);
  assert.deepEqual(rowsOf(top), [{ branch, prefix: "" }]);
});

test("side branch records parent, split turn, and turn index; newer side continues", () => {
  const entries = [
    user("u1"),
    assistant("a1", "u1"),
    user("u2a", "a1"),
    assistant("a2a", "u2a"),
    user("u2b", "a1"),
    assistant("a2b", "u2b"),
  ];
  const { roots } = turnsOf(entries);
  const top = readBranches(roots);
  assert.equal(top.length, 1);
  const main = top[0];
  assert.deepEqual(turnIds(main), ["u1", "u2b"]);
  assert.equal(main.children.length, 1);
  const side = main.children[0];
  assert.deepEqual(turnIds(side), ["u2a"]);
  assert.equal(side.parent, main);
  assert.equal(side.from, main.turns[0]);
  assert.equal(side.splitIndex, 1);

  assert.deepEqual(
    rowsOf(top).map((r) => [r.branch.id, r.prefix]),
    [
      ["u1", ""],
      ["u2a", "└─ "],
    ],
  );
});

test("nested branches keep hierarchy, split indices, and collapse subtrees", () => {
  const entries = [
    user("u1"),
    assistant("a1", "u1"),
    user("u2a", "a1"),
    assistant("a2a", "u2a"),
    user("u3c", "a2a"),
    assistant("a3c", "u3c"),
    user("u4x", "a3c"),
    assistant("a4x", "u4x"),
    user("u4y", "a3c"),
    assistant("a4y", "u4y"),
    user("u2b", "a1"),
    assistant("a2b", "u2b"),
  ];
  const { roots } = turnsOf(entries);
  const top = readBranches(roots);
  const main = top[0];
  assert.deepEqual(turnIds(main), ["u1", "u2b"]);
  const side = main.children[0];
  assert.deepEqual(turnIds(side), ["u2a", "u3c", "u4y"]);
  assert.equal(side.splitIndex, 1);
  const grand = side.children[0];
  assert.deepEqual(turnIds(grand), ["u4x"]);
  assert.equal(grand.parent, side);
  assert.equal(grand.from, side.turns[1]);
  assert.equal(grand.splitIndex, 2);
  assert.equal(allBranches(top).length, 3);

  const allOpen = rowsOf(top);
  assert.deepEqual(
    allOpen.map((r) => [r.branch.id, r.prefix]),
    [
      ["u1", ""],
      ["u2a", "└─ "],
      ["u4x", "   └─ "],
    ],
  );

  const collapsedMain = defaultCollapsed(top, []);
  assert.equal(collapsedMain.has("u1"), true);
  assert.equal(collapsedMain.has("u2a"), true);
  assert.equal(collapsedMain.has("u4x"), false);
  assert.deepEqual(
    rowsOf(top, collapsedMain).map((r) => r.branch.id),
    ["u1"],
  );

  // opening a branch expands it and every ancestor
  const openSide = defaultCollapsed(top, [side]);
  assert.deepEqual(
    rowsOf(top, openSide).map((r) => r.branch.id),
    ["u1", "u2a", "u4x"],
  );

  // collapsing the side branch explicitly hides its child while keeping the root open
  const collapsedSide = new Set(["u2a"]);
  assert.deepEqual(
    rowsOf(top, collapsedSide).map((r) => r.branch.id),
    ["u1", "u2a"],
  );

  const openGrand = defaultCollapsed(top, [grand]);
  assert.deepEqual(
    rowsOf(top, openGrand).map((r) => r.branch.id),
    ["u1", "u2a", "u4x"],
  );
});

test("siblings order by split point and connectors recompute when filtered", () => {
  const entries = [
    user("u1"),
    assistant("a1", "u1"),
    user("u2a", "a1"),
    assistant("a2a", "u2a"),
    user("u2b", "a1"),
    assistant("a2b", "u2b"),
    user("u2c", "a1"),
    assistant("a2c", "u2c"),
  ];
  const { roots } = turnsOf(entries);
  const top = readBranches(roots);
  const main = top[0];
  assert.deepEqual(turnIds(main), ["u1", "u2c"]);
  assert.deepEqual(
    main.children.map((b) => [b.id, b.splitIndex]),
    [
      ["u2b", 1],
      ["u2a", 1],
    ],
  );
  assert.deepEqual(
    rowsOf(top).map((r) => [r.branch.id, r.prefix]),
    [
      ["u1", ""],
      ["u2b", "├─ "],
      ["u2a", "└─ "],
    ],
  );
  const onlyA = new Set(["u1", "u2a"]);
  assert.deepEqual(
    rowsOf(top, new Set(), (b) => onlyA.has(b.id)).map((r) => [r.branch.id, r.prefix]),
    [
      ["u1", ""],
      ["u2a", "└─ "],
    ],
  );
});

test("branch icons stay empty without Nerd Fonts and distinguish branches when enabled", () => {
  assert.equal(branchIcon(false, false), "");
  assert.equal(branchIcon(true, false), "");
  assert.equal(branchIcon(false, true), "\uE0A0");
  assert.equal(branchIcon(true, true), "\uF126");
  assert.notEqual(branchIcon(false, true), branchIcon(true, true));
});
