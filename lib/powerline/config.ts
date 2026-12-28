import { readFileSync } from "node:fs";
import { join } from "node:path";

export type SegmentId =
	| "model"
	| "thinking"
	| "path"
	| "git"
	| "subagents"
	| "context_pct"
	| "token_in"
	| "token_out"
	| "cache_read"
	| "cache_write"
	| "cost"
	| "extension_statuses";

export type PresetName = "default" | "minimal" | "compact" | "full" | "nerd";
export type BarPlacement = "above" | "below";
export type WorkingIndicatorPlacement = "editor-border" | "above-powerline";

export interface PowerlineConfig {
	enabled: boolean;
	preset: PresetName;
	placement: BarPlacement;
	workingIndicatorPlacement: WorkingIndicatorPlacement;
	gitStatus: boolean;
	disabledSegments: SegmentId[];
}

export const PRESETS: Record<PresetName, readonly SegmentId[]> = {
	default: ["model", "thinking", "path", "git", "subagents", "context_pct", "token_in", "token_out", "cost", "extension_statuses"],
	minimal: ["path", "git", "subagents", "context_pct"],
	compact: ["model", "git", "subagents", "context_pct", "cost"],
	full: ["model", "thinking", "path", "git", "subagents", "context_pct", "token_in", "token_out", "cache_read", "cache_write", "cost", "extension_statuses"],
	nerd: ["model", "thinking", "path", "git", "subagents", "context_pct", "token_in", "token_out", "cache_read", "cache_write", "cost", "extension_statuses"],
};

export const DEFAULT_CONFIG: PowerlineConfig = {
	enabled: true,
	preset: "default",
	placement: "below",
	workingIndicatorPlacement: "editor-border",
	gitStatus: false,
	disabledSegments: [],
};

const VALID_SEGMENTS = new Set<string>(PRESETS.full);

export function isPresetName(value: string): value is PresetName {
	return value in PRESETS;
}

function parsePartial(raw: unknown): Partial<PowerlineConfig> {
	if (!raw || typeof raw !== "object") return {};
	const obj = raw as Record<string, unknown>;
	const out: Partial<PowerlineConfig> = {};
	if (typeof obj.enabled === "boolean") out.enabled = obj.enabled;
	if (typeof obj.preset === "string" && isPresetName(obj.preset)) out.preset = obj.preset;
	if (obj.placement === "above" || obj.placement === "below") out.placement = obj.placement;
	if (obj.workingIndicatorPlacement === "editor-border" || obj.workingIndicatorPlacement === "above-powerline") {
		out.workingIndicatorPlacement = obj.workingIndicatorPlacement;
	}
	if (typeof obj.gitStatus === "boolean") out.gitStatus = obj.gitStatus;
	if (Array.isArray(obj.disabledSegments)) {
		out.disabledSegments = obj.disabledSegments.filter((s): s is SegmentId => typeof s === "string" && VALID_SEGMENTS.has(s));
	}
	return out;
}

/** Read `magus.powerline` from a settings.json file; returns {} if missing or invalid. */
export function readSettingsFile(filePath: string): Partial<PowerlineConfig> {
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { magus?: { powerline?: unknown } };
		return parsePartial(parsed?.magus?.powerline);
	} catch {
		return {};
	}
}

/** Merge defaults, global `~/.pi/agent/settings.json`, and project `.pi/settings.json`. */
export function loadConfig(agentDir: string, cwd: string): PowerlineConfig {
	const globalCfg = readSettingsFile(join(agentDir, "settings.json"));
	const projectCfg = readSettingsFile(join(cwd, ".pi", "settings.json"));
	return {
		...DEFAULT_CONFIG,
		...globalCfg,
		...projectCfg,
		disabledSegments: projectCfg.disabledSegments ?? globalCfg.disabledSegments ?? DEFAULT_CONFIG.disabledSegments,
	};
}

export function resolveSegments(config: PowerlineConfig): SegmentId[] {
	const disabled = new Set(config.disabledSegments);
	return PRESETS[config.preset].filter((id) => !disabled.has(id));
}
