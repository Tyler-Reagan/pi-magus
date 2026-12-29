import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { visibleWidth, type EditorTheme, type TUI } from "@earendil-works/pi-tui";
import { RoundedEditor } from "../extensions/powerline.ts";
import { DEFAULT_CONFIG, isPresetName, loadConfig, PRESETS, resolveSegments } from "../lib/powerline/config.ts";
import { fitSegments, renderBar } from "../lib/powerline/layout.ts";
import {
	activeSubagentCount,
	applySubagentEvent,
	buildSegments,
	createSubagentState,
	formatCost,
	formatPath,
	formatTokens,
	parseGitPorcelain,
	sumSessionUsage,
} from "../lib/powerline/segments.ts";

const plainStyler = {
	fg: (_tone: string, text: string) => text,
	sep: (text: string) => text,
};

test("loadConfig merges defaults, global, and project settings under magus.powerline", () => {
	const root = mkdtempSync(join(tmpdir(), "magus-pl-"));
	const agentDir = join(root, "agent");
	const cwd = join(root, "proj");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(cwd, ".pi"), { recursive: true });

	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({
			magus: {
				powerline: {
					preset: "compact",
					gitStatus: true,
					disabledSegments: ["cost"],
				},
			},
		}),
	);
	writeFileSync(
		join(cwd, ".pi", "settings.json"),
		JSON.stringify({
			magus: {
				powerline: {
					placement: "above",
					workingIndicatorPlacement: "above-powerline",
				},
			},
		}),
	);

	const cfg = loadConfig(agentDir, cwd);
	assert.equal(cfg.preset, "compact");
	assert.equal(cfg.gitStatus, true);
	assert.equal(cfg.placement, "above");
	assert.equal(cfg.workingIndicatorPlacement, "above-powerline");
	assert.deepEqual(cfg.disabledSegments, ["cost"]);
	assert.deepEqual(resolveSegments(cfg), ["model", "git", "subagents", "context_pct"]);
});

test("loadConfig falls back to defaults on missing or invalid JSON", () => {
	const root = mkdtempSync(join(tmpdir(), "magus-pl-bad-"));
	writeFileSync(join(root, "settings.json"), "{not-json");
	assert.deepEqual(loadConfig(root, root), DEFAULT_CONFIG);
});

test("preset validation rejects inherited names and full and nerd share segments", () => {
	assert.equal(isPresetName("toString"), false);
	assert.equal(isPresetName("constructor"), false);
	assert.strictEqual(PRESETS.full, PRESETS.nerd);

	const root = mkdtempSync(join(tmpdir(), "magus-pl-preset-"));
	for (const preset of ["toString", "constructor"]) {
		writeFileSync(join(root, "settings.json"), JSON.stringify({ magus: { powerline: { preset } } }));
		assert.equal(loadConfig(root, root).preset, DEFAULT_CONFIG.preset);
	}
});

function makeRoundedEditor(rows = 12): RoundedEditor {
	const tui = { terminal: { rows }, requestRender() {} } as unknown as TUI;
	const identity = (text: string) => text;
	const theme: EditorTheme = {
		borderColor: identity,
		selectList: {
			selectedPrefix: identity,
			selectedText: identity,
			description: identity,
			scrollInfo: identity,
			noMatch: identity,
		},
	};
	return new RoundedEditor(tui, theme, { matches: () => false } as never, false);
}

function assertRoundedEditorLines(lines: readonly string[], width: number): void {
	assert.ok(lines[0]?.startsWith("╭") && lines[0]?.endsWith("╮"));
	assert.ok(lines.some((line) => line.startsWith("╰") && line.endsWith("╯")));
	for (const line of lines) assert.equal(visibleWidth(line), width, JSON.stringify(line));
}

test("RoundedEditor keeps rounded borders and all lines at the requested width", async () => {
	const narrowLines = makeRoundedEditor().render(6);
	assertRoundedEditorLines(narrowLines, 6);

	const editor = makeRoundedEditor();
	editor.setAutocompleteProvider({
		getSuggestions: async () => ({ items: [{ value: "/hello", label: "/hello" }], prefix: "/h" }),
		applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
	});
	editor.setText("/");
	editor.handleInput("h");
	await new Promise((resolve) => setTimeout(resolve, 0));

	const autocompleteLines = editor.render(12);
	assert.ok(autocompleteLines.length > narrowLines.length);
	assertRoundedEditorLines(autocompleteLines, 12);
});

test("parseGitPorcelain counts staged, dirty, and untracked files", () => {
	const out = ["M  a.ts", " M b.ts", "MM c.ts", "?? d.ts", "?? e.ts"].join("\n");
	assert.deepEqual(parseGitPorcelain(out), { staged: 2, dirty: 2, untracked: 2 });
});

test("applySubagentEvent follows pi-subagents event names, lifecycle status, and completion cost", () => {
	const state = createSubagentState();
	assert.equal(applySubagentEvent(state, "subagent:async-started", { id: "run-1", agents: ["worker"] }), true);
	assert.equal(applySubagentEvent(state, "subagent:async-started", { id: "run-1" }), false); // already tracked
	assert.equal(applySubagentEvent(state, "task:subagent:lifecycle", { id: "fg-1", status: "started", agent: "worker", mode: "foreground" }), true);
	assert.equal(activeSubagentCount(state), 2);

	assert.equal(applySubagentEvent(state, "task:subagent:lifecycle", { id: "fg-1", status: "completed" }), true);
	assert.equal(applySubagentEvent(state, "subagent:async-complete", { id: "run-1", runId: "run-1", totalCost: { costUsd: 0.015 } }), true);
	assert.equal(activeSubagentCount(state), 0);
	assert.equal(state.totalCost, 0.015);

	assert.equal(applySubagentEvent(state, "subagent:async-started", { id: "run-2" }), true);
	assert.equal(applySubagentEvent(state, "subagent:process-terminal", { runId: "run-2" }), true);
	assert.equal(activeSubagentCount(state), 0);
});

test("sumSessionUsage sums assistant, toolResult, usage, and compaction entries", () => {
	const totals = sumSessionUsage([
		{ type: "message", message: { role: "assistant", usage: { input: 1000, output: 200, cacheRead: 500, cacheWrite: 100, cost: { total: 0.02 } } } },
		{ type: "usage", usage: { input: 300, output: 50, cost: { total: 0.01 } } },
		{ type: "compaction", usage: { input: 400, output: 100, cost: { total: 0.005 } } },
	]);
	assert.equal(totals.input, 1700);
	assert.equal(totals.output, 350);
	assert.equal(totals.cacheRead, 500);
	assert.equal(totals.cacheWrite, 100);
	assert.ok(Math.abs(totals.cost - 0.035) < 1e-9);
});

test("buildSegments renders every extension status and color-codes context thresholds", () => {
	const subagents = createSubagentState();
	applySubagentEvent(subagents, "subagent:async-started", { id: "a" });

	const segs = buildSegments(["model", "git", "subagents", "context_pct", "extension_statuses"], {
		model: "claude-sonnet-4",
		cwd: "/tmp/repo",
		gitBranch: "main",
		gitDirty: { staged: 1, dirty: 2, untracked: 0 },
		contextPercent: 92,
		contextWindow: 200_000,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
		subagents,
		extensionStatuses: new Map([
			["subagent-slash", "running..."],
			["ci", "tests ok"],
		]),
	});

	assert.equal(segs.find((s) => s.id === "git")?.tone, "warning");
	assert.ok(segs.find((s) => s.id === "git")?.text.includes("+1!2"));
	assert.equal(segs.find((s) => s.id === "context_pct")?.tone, "error");
	assert.equal(segs.find((s) => s.id === "subagents")?.text, "󱜙 1");
	assert.equal(segs.find((s) => s.id === "extension_statuses")?.text, "running... · tests ok");
});

test("fitSegments and renderBar drop lowest-priority segments first for narrow Rex panes", () => {
	const segs = buildSegments(["model", "path", "git", "context_pct", "token_in", "token_out", "cost"], {
		model: "gemini-2.5-pro",
		cwd: "/Users/me/src/pi-magus",
		gitBranch: "feat/powerline",
		contextPercent: 42,
		contextWindow: 1_000_000,
		usage: { input: 12_400, output: 3_100, cacheRead: 0, cacheWrite: 0, cost: 0.125 },
		subagents: createSubagentState(),
		extensionStatuses: new Map(),
	});

	const narrow = fitSegments(segs, 52);
	const ids = narrow.map((s) => s.id);
	assert.ok(ids.includes("model"));
	assert.ok(ids.includes("context_pct"));
	assert.ok(!ids.includes("token_out")); // dropped before higher-priority segments

	const bar = renderBar(segs, 52, plainStyler);
	assert.ok(visibleWidth(bar) <= 52);
});

test("formatting helpers stay compact", () => {
	assert.equal(formatTokens(950), "950");
	assert.equal(formatTokens(1500), "1.5k");
	assert.equal(formatTokens(42_000), "42k");
	assert.equal(formatTokens(999_999), "1.0M");
	assert.equal(formatTokens(9_999_999), "10M");
	assert.equal(formatCost(0.0025), "$0.0025");
	assert.equal(formatCost(1.5), "$1.50");
	assert.equal(formatPath("/Users/me/src/pi-magus", "/Users/me", true), "pi-magus");
	assert.equal(formatPath("/Users/me/src/pi-magus", "/Users/me", false), "~/src/pi-magus");
});
