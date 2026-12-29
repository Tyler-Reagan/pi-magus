/**
 * /branches — a branch browser with a real hierarchy: branches fork under the
 * branch they split from, foldable so long sessions stay readable.
 *
 *   ↑↓ move · tab/←→ switch side · enter jump there · space fold · / search · r rename · b back · e end · esc close
 *
 * Search covers your messages and the agent's last replies in every branch.
 * Clearing it with esc stays on the match you had selected, with the
 * conversation around it.
 *
 * The session is reduced to turns (your message + the agent's last reply). At
 * each fork, the most recently used side continues its branch; the others
 * become child branches shown beneath their parent. Child rows show where and
 * when they forked in the preview header. Branches without the active path are
 * folded by default.
 *
 * Forks made with /fork, /clone or /fork-split live in their own session files.
 * They are part of the tree too; jumping to one switches to its session.
 *
 * Jumping works like /tree, including the choice to summarize what you leave.
 * ● is where you are, ↩ is where you last jumped from.
 *
 * Inspired by builtbyleo/pi-branches (MIT, https://github.com/builtbyleo/pi-branches).
 */
import { BorderedLoader, getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type OverlayOptions } from "@earendil-works/pi-tui";
import { join } from "node:path";
import { dialogFrame, POPUP_OVERLAY, popupDialog, popupMaxLines } from "../lib/dialog.ts";
import { mergeEntries, relatedSessions } from "../lib/family.ts";
import { isOpenElsewhere, markOpen } from "../lib/open-sessions.ts";
import { allBranches, defaultCollapsed, readBranches, readTurns, rowsOf } from "../lib/tree.ts";
import type { Branch, Row, Turn } from "../lib/tree.ts";

type Item = { id: string; turn: Turn; who: "you" | "pi"; text: string; label?: string };
type Side = "left" | "right";
/** What to do, and what was selected, so the view can reopen in the same place. */
type Action = { type: "jump"; id: string; branch?: string; side: Side; item?: string };
type Previous = { id: string; turn: Turn };
/** This session and the ones related to it by forking, as one. */
type Family = { entries: any[]; entry: (id: string) => any; label: (id: string) => string | undefined; isHere: (id: string) => boolean };
type View = { last?: Action; collapsed?: Set<string> };

const NARROW = 70; // below this many columns, show one side at a time
const BRANCH_OVERLAY: OverlayOptions = { ...POPUP_OVERLAY, width: "90%", maxHeight: "90%" };

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

function textOf(entry: any): string {
	const content = entry.message.content;
	const text =
		typeof content === "string"
			? content
			: content
					.filter((c: any) => c.type === "text")
					.map((c: any) => c.text)
					.join(" ");
	const skill = text.match(/^<skill name="([^"]+)"[\s\S]*?<\/skill>\s*([\s\S]*)$/);
	return oneLine(skill ? `/skill:${skill[1]} ${skill[2]}` : text);
}

function itemsOf(branch: Branch, family: Family): Item[] {
	return branch.turns.flatMap((turn, i) => {
		const items: Item[] = [
			{
				id: turn.entry.id,
				turn,
				who: "you",
				text: textOf(turn.entry) || "(image)",
				label: family.label(turn.entry.id),
			},
		];
		// walk back from the end of the turn to the agent's last text
		let id: string | null = branch.turns[i + 1]?.entry.parentId ?? turn.tip;
		while (id && id !== turn.entry.id) {
			const entry: any = family.entry(id);
			if (entry?.type === "message" && entry.message.role === "assistant" && textOf(entry)) {
				items.push({ id, turn, who: "pi", text: textOf(entry), label: family.label(id) });
				break;
			}
			id = entry?.parentId ?? null;
		}
		return items;
	});
}

function age(timestamp: string): string {
	const minutes = Math.max(0, (Date.now() - Date.parse(timestamp)) / 60_000);
	if (minutes < 60) return `${Math.floor(minutes)}m`;
	if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
	return `${Math.floor(minutes / 1440)}d`;
}

const fit = (s: string, width: number) => {
	const cut = truncateToWidth(s, width, "…");
	return cut + " ".repeat(Math.max(0, width - visibleWidth(cut)));
};

const wordsOf = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

const matches = (text: string, words: string[]) => {
	const lower = text.toLowerCase();
	return words.every((w) => lower.includes(w));
};

/** Start long text just before the first match, so the match is on screen. */
function snippet(text: string, words: string[]): string {
	const at = Math.min(...words.map((w) => text.toLowerCase().indexOf(w)).filter((i) => i >= 0));
	return Number.isFinite(at) && at > 60 ? `…${text.slice(at - 40)}` : text;
}

/** The part of `lines` that keeps rows first..last on screen. */
function scroll(lines: string[], first: number, last: number, height: number): string[] {
	const max = Math.max(0, lines.length - height);
	const top = Math.min(max, Math.max(0, Math.min(first, Math.floor((first + last - height) / 2) + 1)));
	return lines.slice(top, top + height);
}

function show(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	family: Family,
	top: Branch[],
	active: Branch | undefined,
	previous: Previous | undefined,
	view: View,
) {
	const all = allBranches(top);
	const entries = family.entries;
	const name = (b: Branch) => family.label(b.id) ?? (textOf(b.turns[0].entry) || "(image)");

	const previousBranch = previous ? all.find((b) => b.turns.includes(previous.turn)) : undefined;
	const lastBranch = view.last?.branch ? all.find((b) => b.id === view.last?.branch) : undefined;
	const collapsed = view.collapsed ?? defaultCollapsed(top, [active, previousBranch, lastBranch]);
	view.collapsed = collapsed;

	return popupDialog<Action | undefined>(
		ctx,
		(tui, theme, keys, done) => {
			let rows: Row[] = [];
			let row = 0;
			let items: Item[] = [];
			let item = 0;
			let side: Side = view.last?.side ?? "left";
			let words: string[] = [];
			let searchCounts = new Map<Branch, number>();

			const search = new Input();
			const rename = new Input({ prompt: "" });
			let typing = false;
			let renaming = false;
			let renameId: string | null = null;

			const cache = new Map<Branch, Item[]>();
			const allItems = (b: Branch) => {
				if (!cache.has(b)) cache.set(b, itemsOf(b, family));
				return cache.get(b)!;
			};
			const visibleItems = (b: Branch | undefined) =>
				b ? allItems(b).filter((it) => matches(`${it.label ?? ""} ${it.text}`, words)) : [];

			const rebuild = (keepBranch?: string, keepItem?: string) => {
				const searching = words.length > 0;
				searchCounts = new Map();
				let include: ((b: Branch) => boolean) | undefined;
				if (searching) {
					const keep = new Set<string>();
					for (const b of all) {
						if (visibleItems(b).length > 0)
							for (let x: Branch | undefined = b; x; x = x.parent) keep.add(x.id);
					}
					include = (b) => keep.has(b.id);
					const sum = (b: Branch): number => {
						let n = visibleItems(b).length;
						for (const child of b.children) n += sum(child);
						searchCounts.set(b, n);
						return n;
					};
					for (const b of top) sum(b);
				}
				rows = rowsOf(top, searching ? new Set() : collapsed, include);
				if (keepBranch !== undefined) {
					const at = rows.findIndex((r) => r.branch.id === keepBranch);
					row = at >= 0 ? at : 0;
				} else {
					row = Math.max(0, Math.min(rows.length - 1, row));
				}
				items = visibleItems(rows[row]?.branch);
				if (keepItem !== undefined) {
					const at = items.findIndex((it) => it.id === keepItem);
					item = at >= 0 ? at : 0;
				} else {
					item = Math.max(0, Math.min(items.length - 1, item));
				}
			};
			rebuild(view.last?.branch ?? active?.id, view.last?.item);

			const finish = (id: string) =>
				done({ type: "jump" as const, id, branch: rows[row]?.branch.id, side, item: items[item]?.id });

			const setQuery = (query: string) => {
				const branchId = rows[row]?.branch.id;
				const itemId = items[item]?.id;
				words = wordsOf(query);
				rebuild(branchId, itemId);
			};
			const mark = (text: string) => {
				if (words.length === 0) return text;
				const any = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
				// no colour here: it would end the colour of the text around the match
				return text.replace(new RegExp(any, "gi"), (m) => theme.bold(theme.underline(m)));
			};

			const left = (width: number, height: number) => {
				if (rows.length === 0) return [theme.fg("muted", "No matches")];
				const searching = words.length > 0;
				const lines = rows.map((r, i) => {
					const b = r.branch;
					const count = searching ? `${searchCounts.get(b) ?? 0} found` : `${b.turns.length}`;
					const info = ` ${count} · ${age(entries[b.latest].timestamp).padStart(3)}`;
					const wasHere = previous && b.turns.includes(previous.turn);
					const dot = b === active ? theme.fg("success", "● ") : wasHere ? theme.fg("warning", "↩ ") : "  ";
					const open = searching || !collapsed.has(b.id);
					const marker = b.children.length ? theme.fg("dim", open ? "▾ " : "▸ ") : "";
					const title = i === row ? theme.fg("accent", theme.bold(name(b))) : name(b);
					if (renaming && i === row) {
						return theme.bg("selectedBg", fit(rename.render(width)[0], width));
					}
					const label = fit(
						`${dot}${theme.fg("dim", r.prefix)}${marker}${title}`,
						Math.max(1, width - info.length),
					);
					const line = label + theme.fg("dim", info);
					return i === row && side === "left" ? theme.bg("selectedBg", line) : line;
				});
				return scroll(lines, row, row, height);
			};

			const right = (width: number, height: number) => {
				const lines: string[] = [];
				let first = 0;
				let last = 0;
				const branch = rows[row]?.branch;
				if (branch?.parent && words.length === 0) {
					const start = branch.turns[0]?.entry.timestamp;
					const when = start ? ` · ${age(start)} ago` : "";
					lines.push(
						theme.fg(
							"dim",
							fit(`↳ forked from ${name(branch.parent)} after turn ${branch.forkIndex}${when}`, width),
						),
						"",
					);
				}
				items.forEach((it, i) => {
					if (it.who === "you" && i > 0) lines.push("");
					const selected = side === "right" && i === item;
					const tag = theme.fg(it.who === "you" ? "accent" : "success", it.who === "you" ? "you " : " pi ");
					const wasHere = it.turn === previous?.turn && items[i + 1]?.turn !== it.turn;
					const label = theme.fg("warning", `${wasHere ? "↩ " : ""}${it.label ? `[${it.label}] ` : ""}`);
					// long messages: two lines, more for the selected one
					const limit = selected ? 8 : 2;
					const text = mark(snippet(it.text, words).slice(0, width * 10));
					// coloured apart from the label, whose own colour would otherwise end the muted one
					const body = it.who === "you" ? text : theme.fg("muted", text);
					const wrapped = wrapTextWithAnsi(label + body, Math.max(1, width - 4));
					const shown = wrapped.slice(0, limit);
					if (wrapped.length > limit) shown[limit - 1] = `${truncateToWidth(shown[limit - 1], width - 6, "")} …`;
					if (selected) first = lines.length;
					shown.forEach((text, n) => {
						const line = fit((n === 0 ? tag : "    ") + text, width);
						lines.push(selected ? theme.bg("selectedBg", line) : line);
					});
					if (selected) last = lines.length - 1;
				});
				return scroll(lines, first, last, height);
			};

			const move = (by: number) => {
				if (side === "left") {
					row = Math.max(0, Math.min(rows.length - 1, row + by));
					items = visibleItems(rows[row]?.branch);
					item = 0;
				} else item = Math.max(0, Math.min(items.length - 1, item + by));
			};

			const toggleFold = () => {
				const branch = rows[row]?.branch;
				if (!branch?.children.length) return false;
				if (collapsed.has(branch.id)) collapsed.delete(branch.id);
				else collapsed.add(branch.id);
				rebuild(branch.id, items[item]?.id);
				return true;
			};

			return {
				capturesViewportInput: true,
				invalidate() {},
				render(width: number): string[] {
					const frame = dialogFrame(theme, width);
					const inner = frame.contentWidth;
					const height = Math.max(0, popupMaxLines(tui, BRANCH_OVERLAY) - 6);

					let body: string[];
					if (inner < NARROW) {
						const lines = side === "left" ? left(inner, height) : right(inner, height);
						body = Array.from({ length: height }, (_, i) => fit(lines[i] ?? "", inner));
					} else {
						const leftWidth = Math.min(48, Math.floor(inner * 0.4));
						const rightWidth = inner - leftWidth - 3;
						const l = left(leftWidth, height);
						const r = right(rightWidth, height);
						body = Array.from(
							{ length: height },
							(_, i) => `${fit(l[i] ?? "", leftWidth)} ${theme.fg("dim", "│")} ${fit(r[i] ?? "", rightWidth)}`,
						);
					}
					const branch = rows[row]?.branch;
					const fold = branch?.children.length && words.length === 0 ? "space fold · " : "";
					const target = side === "left" ? branch?.turns.at(-1)?.tip : items[item]?.id;
					const canRename = branch && family.isHere(branch.id);
					const jump =
						target && !family.isHere(target)
							? "enter switch to its session"
							: side === "left"
								? "enter continue branch"
								: items[item]?.who === "you"
									? "enter edit & retry"
									: "enter continue here";
					const back = previous ? "b jump back · " : "";
					const hint =
						words.length > 0 ? "e end · / edit search · esc clear search" : `e end · / search · ${canRename ? "r rename · " : ""}esc close`;
					search.focused = typing && !renaming;
					rename.focused = renaming;
					let help: string;
					if (renaming) {
						help = theme.fg("dim", fit("enter save · esc cancel · empty clears the name", inner));
					} else if (typing) {
						const hintText = " enter apply · esc cancel";
						const hintWidth = visibleWidth(hintText);
						const showHint = inner >= hintWidth + 12;
						const inputWidth = showHint ? inner - hintWidth : inner;
						const input = fit(search.render(inputWidth)[0] ?? "", inputWidth);
						help = showHint ? input + theme.fg("dim", hintText) : input;
					} else {
						help = theme.fg("dim", fit(`↑↓ move · tab side · ${jump} · ${fold}${back}${hint}`, inner));
					}
					const title = renaming
						? "Rename branch"
						: typing
							? words.length > 0
								? `Search: ${words.join(" ")}`
								: "Search"
							: words.length > 0
								? `Search: ${words.join(" ")}`
								: `Branches (${all.length})`;
					return [
						frame.top(),
						frame.row(theme.fg("accent", theme.bold(title))),
						frame.divider(),
						...body.map((line) => frame.row(line)),
						frame.divider(),
						frame.row(help),
						frame.bottom(),
					].map((line) => truncateToWidth(line, width));
				},
				handleInput(data: string) {
					if (renaming) {
						if (keys.matches(data, "tui.select.cancel")) {
							renaming = false;
							renameId = null;
						} else if (keys.matches(data, "tui.select.confirm")) {
							const label = rename.getValue().trim();
							if (renameId) {
								pi.setLabel(renameId, label || undefined);
								cache.clear();
								rebuild(renameId, items[item]?.id);
							}
							renaming = false;
							renameId = null;
						} else rename.handleInput(data);
						return tui.requestRender();
					}
					const arrow = keys.matches(data, "tui.select.up") || keys.matches(data, "tui.select.down");
					if (keys.matches(data, "tui.select.cancel")) {
						if (!typing && words.length === 0) return done(undefined);
						typing = false;
						search.setValue("");
						setQuery("");
						return tui.requestRender();
					}
					if (typing && !arrow) {
						if (keys.matches(data, "tui.select.confirm") || matchesKey(data, "tab")) {
							typing = false;
							if (words.length > 0 && items.length > 0) side = "right";
						} else {
							search.handleInput(data);
							setQuery(search.getValue());
						}
						return tui.requestRender();
					}
					if (data === "/") {
						typing = true;
						side = "left";
						return tui.requestRender();
					}
					if (keys.matches(data, "tui.select.confirm")) {
						const id = side === "left" ? rows[row]?.branch.turns.at(-1)?.tip : items[item]?.id;
						return id ? finish(id) : undefined;
					}
					if (data === "b" && previous) return finish(previous.id);
					if (data === "r" && rows[row] && family.isHere(rows[row].branch.id)) {
						side = "left";
						renaming = true;
						renameId = rows[row].branch.id;
						rename.setValue(family.label(renameId) ?? "");
						return tui.requestRender();
					}
					if (data === " " && toggleFold()) return tui.requestRender();
					if (data === "e" && rows[row]) {
						// the end of the whole conversation, not of the search results
						search.setValue("");
						setQuery("");
						side = "right";
						item = items.length - 1;
						return tui.requestRender();
					}
					if (keys.matches(data, "tui.select.up") || data === "k") move(-1);
					else if (keys.matches(data, "tui.select.down") || data === "j") move(1);
					else if (keys.matches(data, "tui.select.pageUp")) move(-10);
					else if (keys.matches(data, "tui.select.pageDown")) move(10);
					else if (data === "g") move(-Infinity);
					else if (data === "G") move(Infinity);
					else if (matchesKey(data, "tab")) side = side === "left" ? "right" : "left";
					else if (matchesKey(data, "left") || data === "h") side = "left";
					else if (matchesKey(data, "right") || data === "l") side = "right";
					tui.requestRender();
				},
			};
		},
		{ blocked: { kind: "question", message: "Branches" }, overlayOptions: BRANCH_OVERLAY },
	);
}

type Summary = { summarize: boolean; customInstructions?: string };

/** The same questions /tree asks. Undefined means the user backed out. */
async function askSummary(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<Summary | undefined> {
	if (pi.getSettings().branchSummary?.skipPrompt) return { summarize: false };
	while (true) {
		const choice = await ctx.ui.select("Summarize branch?", [
			"No summary",
			"Summarize",
			"Summarize with custom prompt",
		]);
		if (choice === undefined) return undefined;
		if (choice !== "Summarize with custom prompt") return { summarize: choice === "Summarize" };
		const customInstructions = await ctx.ui.editor("Custom summarization instructions");
		if (customInstructions !== undefined) return { summarize: true, customInstructions };
	}
}

async function jump(ctx: ExtensionCommandContext, id: string, summary: Summary): Promise<"done" | "aborted"> {
	let aborted = false;
	let cancelled = false;
	if (summary.summarize) {
		// an overlay, because closing any other custom view would undo the editor text set by the jump
		const error = await ctx.ui.custom<unknown>(
			(tui, theme, _keys, done) => {
				const loader = new BorderedLoader(tui, theme, "Summarizing branch...");
				loader.onAbort = () => {
					aborted = true;
					ctx.abort();
				};
				ctx.navigateTree(id, summary).then((result) => {
					cancelled = result.cancelled;
					done(undefined);
				}, done);
				return loader;
			},
			{ overlay: true, overlayOptions: { width: 60 } },
		);
		if (error) throw error;
	} else ({ cancelled } = await ctx.navigateTree(id, summary));

	if (cancelled) ctx.ui.notify(aborted ? "Branch summarization cancelled" : "Navigation cancelled", "info");
	return cancelled && aborted ? "aborted" : "done";
}

/** Open another session at `id`. The old `ctx` is dead once this succeeds. */
async function switchTo(ctx: ExtensionCommandContext, path: string, id: string): Promise<void> {
	const { cancelled } = await ctx.switchSession(path, {
		withSession: async (next) => {
			if (next.sessionManager.getLeafId() !== id) await next.navigateTree(id, { summarize: false });
		},
	});
	if (cancelled) ctx.ui.notify("Navigation cancelled", "info");
}

export default function (pi: ExtensionAPI) {
	// where the last jump started, also when it was made with /tree
	let previousId: string | null = null;
	pi.on("session_tree", (event) => {
		if (event.oldLeafId !== event.newLeafId) previousId = event.oldLeafId;
	});

	const openDir = join(getAgentDir(), "pi-magus-open");
	pi.on("session_start", (_event, ctx) => markOpen(openDir, ctx.sessionManager.getSessionFile()));
	pi.on("session_shutdown", () => markOpen(openDir, undefined));

	pi.registerCommand("branches", {
		description: "Browse the session tree, with foldable branches and fork provenance",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") return;
			const view: View = {};
			const session = ctx.sessionManager;
			const file = session.getSessionFile();
			const related = file ? relatedSessions(file, session.getHeader()?.parentSession, session.getSessionDir()) : [];
			while (true) {
				const current = session.getEntries();
				const entries = mergeEntries(current, related);
				const byId = new Map(entries.map((e) => [e.id, e]));
				const isHere = (id: string) => session.getEntry(id) !== undefined;
				const family: Family = {
					entries,
					entry: (id) => byId.get(id),
					label: (id) => (isHere(id) ? session.getLabel(id) : related.find((s) => s.labels.has(id))?.labels.get(id)),
					isHere,
				};
				const { roots, owner } = readTurns(entries);
				// a turn shared with other sessions ends where this session left it
				for (const entry of current) {
					const turn = owner.get(entry.id);
					if (turn) turn.tip = entry.id;
				}
				const top = readBranches(roots);
				if (top.length === 0) return ctx.ui.notify("Nothing here yet. Send a message first.", "info");

				const all = allBranches(top);
				const leaf = ctx.sessionManager.getLeafId();
				const here = leaf ? owner.get(leaf) : undefined;
				const active = all.find((b) => here && b.turns.includes(here));
				const previousTurn = previousId ? owner.get(previousId) : undefined;
				const previous = previousId && previousTurn ? { id: previousId, turn: previousTurn } : undefined;
				const action = await show(pi, ctx, family, top, active, previous, view);
				if (!action) return;
				view.last = action;

				// your own message is still a jump from here: it goes back in the editor
				if (action.id === leaf && here?.entry.id !== leaf) return ctx.ui.notify("You're already here.", "info");
				if (!ctx.isIdle())
					return ctx.ui.notify("The agent is still working. Stop it or wait before jumping.", "warning");
				// the session it was written in, not a later copy
				const other = isHere(action.id) ? undefined : related.find((s) => s.ids.has(action.id));
				try {
					if (other) {
						const warning = "Another pi has this session open. If both continue it, their messages end up mixed in one file.";
						if (isOpenElsewhere(openDir, other.path) && !(await ctx.ui.confirm("Switch anyway?", warning))) continue;
						return await switchTo(ctx, other.path, action.id);
					}
					const summary = await askSummary(pi, ctx);
					if (!summary) continue;
					if ((await jump(ctx, action.id, summary)) === "done") return;
				} catch (error) {
					return ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				}
			}
		},
	});
}
