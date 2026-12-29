/**
 * /powerline — Powerline-style status bar and rounded editor border for pi / pi-bolt.
 *
 * Config lives under `magus.powerline` in ~/.pi/agent/settings.json and .pi/settings.json:
 *   { "magus": { "powerline": { "preset": "default", "placement": "below", "workingIndicatorPlacement": "editor-border", "gitStatus": false, "disabledSegments": [] } } }
 *
 * Commands:
 *   /powerline                                    toggle on/off
 *   /powerline <default|minimal|compact|full|nerd> switch preset
 *   /powerline placement <above|below|toggle>     move bar above or below editor
 *   /powerline indicator <editor-border|above-powerline|toggle>
 *   /powerline git-status <on|off|toggle>         toggle dirty/staged git counts
 *   /powerline reload                             reload settings.json
 */
import {
	CustomEditor,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
	type ReadonlyFooterDataProvider,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import {
	isPresetName,
	loadConfig,
	PRESETS,
	resolveSegments,
	type PowerlineConfig,
} from "../lib/powerline/config.ts";
import { renderBar, type BarStyler } from "../lib/powerline/layout.ts";
import {
	applySubagentEvent,
	buildSegments,
	createSubagentState,
	parseGitPorcelain,
	sumSessionUsage,
	type GitDirty,
	type SegmentTone,
	type UsageTotals,
} from "../lib/powerline/segments.ts";

const WIDGET_KEY = "magus-powerline";
const SUBAGENT_EVENTS = [
	"subagent:async-started",
	"subagent:async-complete",
	"subagent:process-terminal",
	"task:subagent:lifecycle",
] as const;

export class RoundedEditor extends CustomEditor {
	private lastBottomLine = "";

	constructor(tui: TUI, theme: EditorTheme, keybindings: ConstructorParameters<typeof CustomEditor>[2], embedWorkingStatus: boolean) {
		super(tui, theme, keybindings, { embedWorkingStatus });
	}

	protected override renderTopBorder(width: number, hiddenLineCount: number): string {
		return this.borderColor("╭") + super.renderTopBorder(width, hiddenLineCount) + this.borderColor("╮");
	}

	protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
		const line = this.borderColor("╰") + super.renderBottomBorder(width, hiddenLineCount) + this.borderColor("╯");
		this.lastBottomLine = line;
		return line;
	}

	override render(width: number): string[] {
		if (width < 4) return super.render(width);
		const inner = super.render(width - 2);
		const foundBottom = this.lastBottomLine ? inner.indexOf(this.lastBottomLine, 1) : -1;
		const bottomIdx = foundBottom >= 1 ? foundBottom : inner.length - 1;
		const side = this.borderColor("│");

		return inner.map((line, i) => {
			if (i === 0 || i === bottomIdx) return line;
			if (i < bottomIdx) return `${side}${line}${side}`;
			return ` ${line} `;
		});
	}
}

function makeStyler(theme: Theme): BarStyler {
	return {
		fg(tone: SegmentTone, text: string): string {
			return theme.fg(tone, text);
		},
		sep(text: string): string {
			return theme.fg("borderMuted", text);
		},
	};
}

export default function (pi: ExtensionAPI) {
	let config: PowerlineConfig = loadConfig(getAgentDir(), process.cwd());
	let activeCtx: ExtensionContext | undefined;
	let footerData: ReadonlyFooterDataProvider | undefined;
	let tuiRef: TUI | undefined;
	let gitDirty: GitDirty | undefined;
	let gitRefreshTimer: ReturnType<typeof setTimeout> | undefined;
	let gitRefreshInFlight = false;
	let gitRefreshPending = false;
	let subagents = createSubagentState();

	let usageCache: { key: string; totals: UsageTotals } | undefined;

	function getUsageTotals(ctx: ExtensionContext): UsageTotals {
		const sm = ctx.sessionManager;
		const entries = sm.getEntries();
		const key = `${sm.getSessionId()}:${sm.getLeafId() ?? ""}:${entries.length}`;
		if (usageCache && usageCache.key === key) return usageCache.totals;
		const totals = sumSessionUsage(entries);
		usageCache = { key, totals };
		return totals;
	}

	function requestRender(): void {
		tuiRef?.requestRender();
	}

	function scheduleGitStatusRefresh(): void {
		if (!config.enabled || !config.gitStatus || !activeCtx) {
			gitDirty = undefined;
			return;
		}
		if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
		gitRefreshTimer = setTimeout(() => {
			gitRefreshTimer = undefined;
			void refreshGitStatus();
		}, 150);
	}

	async function refreshGitStatus(): Promise<void> {
		if (!config.enabled || !config.gitStatus || !activeCtx) {
			gitRefreshPending = false;
			return;
		}
		if (gitRefreshInFlight) {
			gitRefreshPending = true;
			return;
		}
		gitRefreshInFlight = true;
		const cwd = activeCtx.cwd;
		try {
			const res = await pi.exec("git", ["status", "--porcelain"], { cwd });
			if (activeCtx?.cwd === cwd) {
				gitDirty = res.code === 0 ? parseGitPorcelain(res.stdout) : undefined;
				requestRender();
			}
		} catch {
			gitDirty = undefined;
		} finally {
			gitRefreshInFlight = false;
			if (gitRefreshPending) {
				gitRefreshPending = false;
				void refreshGitStatus();
			}
		}
	}

	function renderPowerlineRow(width: number, theme: Theme): string[] {
		const ctx = activeCtx;
		if (!ctx || !footerData) return [];

		const segmentIds = resolveSegments(config);
		const contextUsage = ctx.getContextUsage();
		const segments = buildSegments(segmentIds, {
			model: ctx.model?.id,
			provider: ctx.model?.provider,
			availableProviders: footerData.getAvailableProviderCount(),
			thinking: pi.getThinkingLevel(),
			cwd: ctx.cwd,
			home: process.env.HOME || process.env.USERPROFILE,
			gitBranch: footerData.getGitBranch(),
			gitDirty: config.gitStatus ? gitDirty : undefined,
			contextPercent: contextUsage?.percent,
			contextWindow: contextUsage?.contextWindow ?? ctx.model?.contextWindow,
			usage: getUsageTotals(ctx),
			subagents,
			extensionStatuses: footerData.getExtensionStatuses(),
			compactPath: config.preset !== "full",
		});

		const line = renderBar(segments, width, makeStyler(theme));
		return line ? [line] : [];
	}

	function applyUI(ctx: ExtensionContext): void {
		activeCtx = ctx;
		if (!ctx.hasUI) return;

		if (!config.enabled) {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			ctx.ui.setFooter(undefined);
			ctx.ui.setEditorComponent(undefined);
			return;
		}

		const embedWorkingStatus = config.workingIndicatorPlacement === "editor-border";
		ctx.ui.setEditorComponent((tui, editorTheme, keybindings) => {
			tuiRef = tui;
			return new RoundedEditor(tui, editorTheme, keybindings, embedWorkingStatus);
		});

		// Always install setFooter so we capture footerData (git branch & extension statuses)
		// and suppress Pi's default footer when the bar is placed above the editor.
		ctx.ui.setFooter((tui, theme, provider) => {
			tuiRef = tui;
			footerData = provider;
			const unsub = provider.onBranchChange(() => {
				scheduleGitStatusRefresh();
				tui.requestRender();
			});
			return {
				render: (width: number) => (config.placement === "below" ? renderPowerlineRow(width, theme) : []),
				invalidate() {},
				dispose() {
					unsub();
				},
			};
		});

		if (config.placement === "above") {
			ctx.ui.setWidget(
				WIDGET_KEY,
				(tui, theme) => {
					tuiRef = tui;
					return {
						render: (width: number) => renderPowerlineRow(width, theme),
						invalidate() {},
					};
				},
				{ placement: "aboveEditor" },
			);
		} else {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
		}

		scheduleGitStatusRefresh();
		requestRender();
	}

	const unsubEvents = SUBAGENT_EVENTS.map((event) =>
		pi.events.on(event, (payload) => {
			if (applySubagentEvent(subagents, event, payload)) requestRender();
		}),
	);

	pi.on("session_start", (_e, ctx) => {
		config = loadConfig(getAgentDir(), ctx.cwd);
		usageCache = undefined;
		subagents = createSubagentState();
		applyUI(ctx);
	});

	pi.on("turn_end", () => {
		scheduleGitStatusRefresh();
		requestRender();
	});

	pi.on("tool_result", (event) => {
		if (!event.isError && (event.toolName === "edit" || event.toolName === "write" || event.toolName === "bash")) {
			scheduleGitStatusRefresh();
		}
	});

	pi.on("session_shutdown", () => {
		if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
		gitRefreshPending = false;
		for (const unsub of unsubEvents) unsub();
	});

	pi.registerCommand("powerline", {
		description: "Configure powerline status bar (preset, placement, indicator, git-status, reload)",
		getArgumentCompletions: (prefix) => {
			const opts = [
				...Object.keys(PRESETS),
				"placement above",
				"placement below",
				"placement toggle",
				"indicator editor-border",
				"indicator above-powerline",
				"indicator toggle",
				"git-status on",
				"git-status off",
				"git-status toggle",
				"reload",
			];
			const matches = opts.filter((o) => o.startsWith(prefix));
			return matches.length ? matches.map((value) => ({ value, label: value })) : null;
		},
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			const [sub, val] = parts;

			if (!sub) {
				config = { ...config, enabled: !config.enabled };
				applyUI(ctx);
				return ctx.ui.notify(`Powerline ${config.enabled ? "enabled" : "disabled"}.`, "info");
			}

			if (isPresetName(sub)) {
				config = { ...config, enabled: true, preset: sub };
				applyUI(ctx);
				return ctx.ui.notify(`Powerline preset: ${sub}`, "info");
			}

			if (sub === "placement") {
				const next =
					val === "above" || val === "below"
						? val
						: config.placement === "below"
							? "above"
							: "below";
				config = { ...config, enabled: true, placement: next };
				applyUI(ctx);
				return ctx.ui.notify(`Powerline placement: ${next}`, "info");
			}

			if (sub === "indicator") {
				const next =
					val === "editor-border" || val === "above-powerline"
						? val
						: config.workingIndicatorPlacement === "editor-border"
							? "above-powerline"
							: "editor-border";
				config = { ...config, enabled: true, workingIndicatorPlacement: next };
				applyUI(ctx);
				return ctx.ui.notify(`Working indicator: ${next}`, "info");
			}

			if (sub === "git-status") {
				const next = val === "on" ? true : val === "off" ? false : !config.gitStatus;
				config = { ...config, gitStatus: next };
				if (!next) gitDirty = undefined;
				applyUI(ctx);
				return ctx.ui.notify(`Git dirty/staged status: ${next ? "on" : "off"}`, "info");
			}

			if (sub === "reload") {
				config = loadConfig(getAgentDir(), ctx.cwd);
				applyUI(ctx);
				return ctx.ui.notify(`Powerline config reloaded (preset: ${config.preset}).`, "info");
			}

			ctx.ui.notify(
				"Usage: /powerline [default|minimal|compact|full|nerd | placement <above|below> | indicator <editor-border|above-powerline> | git-status <on|off> | reload]",
				"info",
			);
		},
	});
}
