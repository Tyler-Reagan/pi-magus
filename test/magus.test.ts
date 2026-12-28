import assert from "node:assert/strict";
import test from "node:test";
import { renderBanner } from "../extensions/magus.ts";

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

test("renderBanner draws the MAGUS art with stars around it in plain mode", () => {
  const lines = renderBanner("plain");
  assert.equal(lines.length, 8);
  const text = lines.join("\n");
  assert.ok(text.includes("███╗   ███╗"), "wordmark missing");
  assert.ok(text.includes("╚══════╝"), "wordmark missing");
  assert.ok([...text].filter((c) => "✦✧⋆·".includes(c)).length >= 10, "stars missing");
  assert.ok(!text.includes("\x1b["), "plain mode must not emit ANSI escapes");
  assert.ok(lines.every((l) => l === l.trimEnd()), "no trailing whitespace");
});

test("renderBanner keeps the same visible glyphs across color modes", () => {
  const plain = renderBanner("plain");
  for (const mode of ["truecolor", "256"] as const) {
    const lines = renderBanner(mode);
    assert.deepEqual(lines.map(stripAnsi), plain);
    assert.ok(lines.join("").includes("\x1b[38;"), `${mode} mode must emit colors`);
  }
});

test("renderBanner uses 24-bit escapes only in truecolor mode", () => {
  const truecolor = renderBanner("truecolor").join("");
  const ansi256 = renderBanner("256").join("");
  assert.ok(truecolor.includes("\x1b[38;2;"));
  assert.ok(ansi256.includes("\x1b[38;5;"));
  assert.ok(!ansi256.includes("\x1b[38;2;"));
});
