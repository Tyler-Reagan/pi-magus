import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { SegmentId } from "./config.ts";

export type SegmentTone = "accent" | "muted" | "dim" | "success" | "warning" | "error" | "text";

export interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export interface GitDirty {
	staged: number;
	dirty: number;
	untracked: number;
}

export interface SubagentState {
	activeIds: Set<string>;
	totalCost: number;
}

export interface SegmentInput {
	model?: string;
	provider?: string;
	availableProviders?: number;
	thinking?: string;
	cwd: string;
	home?: string;
	gitBranch: string | null;
	gitDirty?: GitDirty;
	contextPercent?: number | null;
	contextWindow?: number;
	usage: UsageTotals;
	subagents: SubagentState;
	extensionStatuses: ReadonlyMap<string, string>;
	compactPath?: boolean;
}

export interface RenderedSegment {
	id: SegmentId;
	text: string;
	tone: SegmentTone;
	/** Higher values survive longer when terminal width shrinks (e.g. Rex splits). */
	priority: number;
}

export function createSubagentState(): SubagentState {
	return { activeIds: new Set(), totalCost: 0 };
}

export function activeSubagentCount(state: SubagentState): number {
	return state.activeIds.size;
}

function payloadIds(data: Record<string, unknown>): string[] {
	return [data.id, data.runId, data.asyncId].filter((v): v is string => typeof v === "string" && v.length > 0);
}

function payloadCost(data: Record<string, unknown>): number {
	const totalCost = data.totalCost as { costUsd?: unknown } | undefined;
	if (typeof totalCost?.costUsd === "number") return totalCost.costUsd;
	const usage = (data.usage ?? data.totalChildUsage) as { cost?: number | { total?: number } } | undefined;
	if (typeof usage?.cost === "number") return usage.cost;
	if (typeof usage?.cost?.total === "number") return usage.cost.total;
	if (typeof data.costUsd === "number") return data.costUsd;
	if (typeof data.cost === "number") return data.cost;
	return 0;
}

/** Update subagent state from the events `pi-subagents` emits on `pi.events`. */
export function applySubagentEvent(state: SubagentState, event: string, payload: unknown): boolean {
	const data = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
	const ids = payloadIds(data);
	let start = false;
	let finish = false;
	let addCost = false;

	if (event === "subagent:async-started") {
		start = true;
	} else if (event === "subagent:async-complete") {
		finish = true;
		addCost = true;
	} else if (event === "subagent:process-terminal") {
		finish = true;
	} else if (event === "task:subagent:lifecycle") {
		const status = data.status ?? data.state;
		if (status === "started" || status === "running") start = true;
		else if (status === "completed" || status === "failed" || status === "stopped" || status === "aborted") finish = true;
	} else {
		return false;
	}

	let changed = false;
	if (start && ids.length > 0) {
		for (const id of ids) {
			if (!state.activeIds.has(id)) {
				state.activeIds.add(id);
				changed = true;
			}
		}
	} else if (finish) {
		for (const id of ids) {
			if (state.activeIds.delete(id)) changed = true;
		}
	}
	if (addCost) {
		const cost = payloadCost(data);
		if (cost > 0) {
			state.totalCost += cost;
			changed = true;
		}
	}
	return changed;
}

export function formatTokens(count: number): string {
	if (count < 1000) return String(Math.round(count));
	if (count < 1_000_000) {
		const k = count / 1000;
		if (k < 9.95) return `${k.toFixed(1)}k`;
		const rounded = Math.round(k);
		return rounded >= 1000 ? "1.0M" : `${rounded}k`;
	}
	const m = count / 1_000_000;
	if (m < 9.95) return `${m.toFixed(1)}M`;
	const rounded = Math.round(m);
	return rounded >= 1000 ? `${(count / 1_000_000_000).toFixed(1)}B` : `${rounded}M`;
}

export function formatCost(cost: number): string {
	if (cost < 0.01) return `$${cost.toFixed(4)}`;
	if (cost < 1) return `$${cost.toFixed(3)}`;
	return `$${cost.toFixed(2)}`;
}

export function formatPath(cwd: string, home?: string, compact = true): string {
	if (compact) return basename(cwd) || cwd;
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const rel = relative(resolvedHome, resolvedCwd);
	const inside = rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
	if (!inside) return cwd;
	return rel === "" ? "~" : `~/${rel.split(sep).join("/")}`;
}

export function parseGitPorcelain(stdout: string): GitDirty {
	let staged = 0;
	let dirty = 0;
	let untracked = 0;
	for (const line of stdout.split(/\r?\n/)) {
		if (line.length < 2) continue;
		const x = line[0];
		const y = line[1];
		if (x === "?" && y === "?") {
			untracked += 1;
		} else {
			if (x !== " " && x !== "?") staged += 1;
			if (y !== " " && y !== "?") dirty += 1;
		}
	}
	return { staged, dirty, untracked };
}

function addUsage(totals: UsageTotals, usage: any): void {
	if (!usage || typeof usage !== "object") return;
	totals.input += Number(usage.input || 0);
	totals.output += Number(usage.output || 0);
	totals.cacheRead += Number(usage.cacheRead || 0);
	totals.cacheWrite += Number(usage.cacheWrite || 0);
	totals.cost += Number(usage.cost?.total || 0);
}

/** Sum cumulative token and cost totals across all session entries. */
export function sumSessionUsage(entries: readonly any[]): UsageTotals {
	const totals: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	for (const entry of entries) {
		if (entry?.type === "usage") {
			addUsage(totals, entry.usage);
		} else if (entry?.type === "message" && entry.message?.role === "assistant") {
			addUsage(totals, entry.message.usage);
		} else if (entry?.type === "message" && entry.message?.role === "toolResult" && entry.message.usage) {
			addUsage(totals, entry.message.usage);
		} else if ((entry?.type === "branch_summary" || entry?.type === "compaction") && entry.usage) {
			addUsage(totals, entry.usage);
		}
	}
	return totals;
}

function sanitize(text: string): string {
	return text.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
}

function contextTone(pct: number): SegmentTone {
	if (pct >= 90) return "error";
	if (pct >= 75) return "warning";
	if (pct < 50) return "success";
	return "text";
}

export function buildSegments(ids: readonly SegmentId[], input: SegmentInput): RenderedSegment[] {
	const out: RenderedSegment[] = [];
	const totalCost = input.usage.cost + input.subagents.totalCost;

	for (const id of ids) {
		switch (id) {
			case "model": {
				if (!input.model) break;
				const label =
					input.provider && (input.availableProviders ?? 0) > 1
						? `${input.provider}/${input.model}`
						: input.model;
				out.push({ id, text: `󰚩 ${label}`, tone: "accent", priority: 100 });
				break;
			}
			case "thinking": {
				if (!input.thinking || input.thinking === "off") break;
				out.push({ id, text: `󰧑 ${input.thinking}`, tone: "muted", priority: 75 });
				break;
			}
			case "path": {
				const p = formatPath(input.cwd, input.home, input.compactPath ?? true);
				if (p) out.push({ id, text: `󰉋 ${p}`, tone: "text", priority: 65 });
				break;
			}
			case "git": {
				if (!input.gitBranch) break;
				const marks: string[] = [];
				if (input.gitDirty) {
					if (input.gitDirty.staged > 0) marks.push(`+${input.gitDirty.staged}`);
					if (input.gitDirty.dirty > 0) marks.push(`!${input.gitDirty.dirty}`);
					if (input.gitDirty.untracked > 0) marks.push(`?${input.gitDirty.untracked}`);
				}
				const suffix = marks.length ? ` ${marks.join("")}` : "";
				const tone: SegmentTone = marks.length ? "warning" : "success";
				out.push({ id, text: ` ${input.gitBranch}${suffix}`, tone, priority: 85 });
				break;
			}
			case "subagents": {
				const count = activeSubagentCount(input.subagents);
				if (count <= 0) break;
				out.push({ id, text: `󱜙 ${count}`, tone: "accent", priority: 90 });
				break;
			}
			case "context_pct": {
				if (input.contextPercent === undefined) break;
				if (input.contextPercent === null) {
					out.push({ id, text: "󰍛 ?%", tone: "muted", priority: 95 });
					break;
				}
				const pct = Math.max(0, input.contextPercent);
				const win = input.contextWindow ? `/${formatTokens(input.contextWindow)}` : "";
				out.push({ id, text: `󰍛 ${pct.toFixed(0)}%${win}`, tone: contextTone(pct), priority: 95 });
				break;
			}
			case "token_in": {
				if (input.usage.input <= 0) break;
				out.push({ id, text: `↑${formatTokens(input.usage.input)}`, tone: "muted", priority: 40 });
				break;
			}
			case "token_out": {
				if (input.usage.output <= 0) break;
				out.push({ id, text: `↓${formatTokens(input.usage.output)}`, tone: "muted", priority: 35 });
				break;
			}
			case "cache_read": {
				if (input.usage.cacheRead <= 0) break;
				out.push({ id, text: `R${formatTokens(input.usage.cacheRead)}`, tone: "dim", priority: 25 });
				break;
			}
			case "cache_write": {
				if (input.usage.cacheWrite <= 0) break;
				out.push({ id, text: `W${formatTokens(input.usage.cacheWrite)}`, tone: "dim", priority: 20 });
				break;
			}
			case "cost": {
				if (totalCost <= 0) break;
				out.push({ id, text: formatCost(totalCost), tone: "muted", priority: 50 });
				break;
			}
			case "extension_statuses": {
				const parts: string[] = [];
				for (const [, val] of input.extensionStatuses) {
					const clean = sanitize(val);
					if (clean) parts.push(clean);
				}
				if (parts.length > 0) {
					out.push({ id, text: parts.join(" · "), tone: "dim", priority: 30 });
				}
				break;
			}
		}
	}

	return out;
}
