/**
 * /branches — a branch browser with a real hierarchy: branches split off the
 * branch they branched from, foldable so long sessions stay readable.
 *
 *   ↑↓ move · tab switch side · ←→ fold/parent-child · enter jump there · space fold · / search · r rename · b back · e end · esc close
 *
 * Search covers your messages and the agent's last replies in every branch.
 * Clearing it with esc stays on the match you had selected, with the
 * conversation around it.
 *
 * The session is reduced to turns (your message + the agent's last reply). At
 * each split, the most recently used side continues its branch; the others
 * become child branches shown beneath their parent. Child rows show where and
 * when they split from their parent in the preview header. Branches without
 * the active path are folded by default.
 *
 * Branches live inside one session file. Forks — separate session files made
 * with /fork, /clone, /fork-split or /clone-split — are a separate concept.
 *
 * Jumping works like /tree, including the choice to summarize what you leave.
 * ● is where you are, ↩ is where you last jumped from.
 *
 * Inspired by builtbyleo/pi-branches (MIT, https://github.com/builtbyleo/pi-branches).
 */
import { BorderedLoader, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type OverlayOptions } from "@earendil-works/pi-tui";
import { dialogFrame, POPUP_OVERLAY, popupDialog, popupMaxLines, wrapHints } from "../lib/dialog.ts";
import { allBranches, branchIcon, defaultCollapsed, readBranches, readTurns, rowsOf } from "../lib/tree.ts";
import { useNerdIcons } from "../lib/icons.ts";
import type { Branch, Row, Turn } from "../lib/tree.ts";

type Item = { id: string; turn: Turn; who: "you" | "pi"; text: string; label?: string };
type Side = "left" | "right";
/** What to do, and what was selected, so the view can reopen in the same place. */
type Action = { type: "jump"; id: string; branch?: string; side: Side; item?: string };
type Previous = { id: string; turn: Turn };
type SessionLookup = { entries: any[]; entry: (id: string) => any; label: (id: string) => string | undefined };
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

function itemsOf(branch: Branch, lookup: SessionLookup): Item[] {
	return branch.turns.flatMap((turn, i) => {
		const items: Item[] = [
			{
				id: turn.entry.id,
				turn,
				who: "you",
				text: textOf(turn.entry) || "(image)",
				label: lookup.label(turn.entry.id),
			},
		];
		// walk back from the end of the turn to the agent's last text
		let id: string | null = branch.turns[i + 1]?.entry.parentId ?? turn.tip;
		while (id && id !== turn.entry.id) {
			const entry: any = lookup.entry(id);
			if (entry?.type === "message" && entry.message.role === "assistant" && textOf(entry)) {
				items.push({ id, turn, who: "pi", text: textOf(entry), label: lookup.label(id) });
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
	lookup: SessionLookup,
	top: Branch[],
	active: Branch | undefined,
	previous: Previous | undefined,
	view: View,
) {
	const all = allBranches(top);
	const entries = lookup.entries;
	const showIcons = useNerdIcons(ctx.cwd, "branches");
	const name = (b: Branch) => lookup.label(b.id) ?? (textOf(b.turns[0].entry) || "(image)");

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
				if (!cache.has(b)) cache.set(b, itemsOf(b, lookup));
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
					const selected = i === row && side === "left";
					if (renaming && i === row) {
						return theme.bg("selectedBg", fit(rename.render(width)[0] ?? "", width));
					}
					const count = searching ? `${searchCounts.get(b) ?? 0} found` : `${b.turns.length}`;
					const info = ` ${count} · ${age(entries[b.latest].timestamp).padStart(3)}`;
					const wasHere = previous && b.turns.includes(previous.turn);
					const arrow = selected ? theme.fg("accent", theme.bold("› ")) : "  ";
					const dot = b === active ? theme.fg("success", "● ") : wasHere ? theme.fg("warning", "↩ ") : "  ";
					const open = searching || !collapsed.has(b.id);
					const marker = b.children.length ? theme.fg("dim", open ? "▾ " : "▸ ") : "  ";
					const icon = showIcons ? `${theme.fg("muted", branchIcon(Boolean(b.parent), true))} ` : "";
					const tail = arrow + dot + marker + icon;
					const tailWidth = visibleWidth(tail);
					const infoWidth = Math.min(visibleWidth(info), Math.max(0, width - tailWidth - 6));
					const infoText = infoWidth < visibleWidth(info) ? truncateToWidth(info, infoWidth, "…") : info;
					const prefixWidth = Math.max(0, width - tailWidth - visibleWidth(infoText) - 8);
					const prefix = theme.fg("dim", truncateToWidth(r.prefix, prefixWidth, ""));
					const nameWidth = Math.max(1, width - tailWidth - visibleWidth(prefix) - visibleWidth(infoText) - 2);
					const cutName = truncateToWidth(name(b), nameWidth, "…");
					const title = selected ? theme.fg("accent", theme.bold(cutName)) : cutName;
					const gap = Math.max(0, width - tailWidth - visibleWidth(prefix) - visibleWidth(cutName) - visibleWidth(infoText));
					const line = `${tail}${prefix}${title}${" ".repeat(gap)}${theme.fg("dim", infoText)}`;
					const remaining = width - visibleWidth(line);
					return selected ? theme.bg("selectedBg", line + " ".repeat(Math.max(0, remaining))) : line;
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
							fit(`↳ branched from ${name(branch.parent)} after turn ${branch.splitIndex}${when}`, width),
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

			const foldOrParent = () => {
				const branch = rows[row]?.branch;
				if (!branch) return;
				if (branch.children.length && !collapsed.has(branch.id)) {
					collapsed.add(branch.id);
					rebuild(branch.id, items[item]?.id);
				} else if (branch.parent) {
					const at = rows.findIndex((r) => r.branch.id === branch.parent?.id);
					if (at >= 0) {
						row = at;
						items = visibleItems(branch.parent);
						item = 0;
					}
				}
			};

			const expandOrChild = () => {
				const branch = rows[row]?.branch;
				if (!branch) return;
				if (branch.children.length && collapsed.has(branch.id)) {
					collapsed.delete(branch.id);
					rebuild(branch.id, items[item]?.id);
				} else if (row + 1 < rows.length && rows[row + 1]?.branch.parent?.id === branch.id) {
					row += 1;
					items = visibleItems(rows[row]?.branch);
					item = 0;
				}
			};

			return {
				capturesViewportInput: true,
				invalidate() {},
				render(width: number): string[] {
					const frame = dialogFrame(theme, width);
					const inner = frame.contentWidth;
					const maxLines = popupMaxLines(tui, BRANCH_OVERLAY);
					search.focused = typing && !renaming;
					rename.focused = renaming;
					const branch = rows[row]?.branch;
					const canRename = Boolean(branch);
					const jump =
						side === "left"
							? "enter continue branch"
							: items[item]?.who === "you"
								? "enter edit & retry"
								: "enter continue here";
					const plainTitle = renaming
						? "Rename branch"
						: typing
							? words.length > 0
								? `Search: ${words.join(" ")}`
								: "Search"
							: words.length > 0
								? `Search: ${words.join(" ")}`
								: `Branches (${all.length})`;
					const title = showIcons ? `${branchIcon(false, true)} ${plainTitle}` : plainTitle;
					const header = [
						frame.top(),
						frame.row(theme.fg("accent", theme.bold(title))),
						frame.divider(),
					];
					// Keep one body row visible; wrap hints instead of clipping them mid-hint.
					const maxHelp = Math.max(0, maxLines - header.length - 3);
					let helpLines: string[];
					if (renaming) {
						helpLines = wrapHints(["enter save", "esc cancel", "empty clears the name"], inner)
							.slice(0, maxHelp)
							.map((line) => theme.fg("dim", line));
					} else if (typing) {
						const hintText = " enter apply · esc cancel";
						const hintWidth = visibleWidth(hintText);
						const showHint = inner >= hintWidth + 12;
						const inputWidth = showHint ? inner - hintWidth : inner;
						const input = fit(search.render(inputWidth)[0] ?? "", inputWidth);
						helpLines = [showHint ? input + theme.fg("dim", hintText) : input];
					} else {
						const searching = words.length > 0;
						const foldHints: string[] = [];
						if (side === "left" && !searching && branch) {
							if (branch.children.length) {
								if (collapsed.has(branch.id)) foldHints.push("→ expand");
								else {
									foldHints.push("← collapse");
									if (row + 1 < rows.length && rows[row + 1]?.branch.parent?.id === branch.id)
										foldHints.push("→ first child");
								}
							} else if (branch.parent) foldHints.push("← parent");
						}
						const escHint = searching ? "esc clear search" : "esc close";
						const hints =
							side === "left"
								? [
										"↑↓ move",
										...foldHints,
										jump,
										...(canRename ? ["r rename"] : []),
										searching ? "/ edit search" : "/ search",
										...(previous ? ["b jump back"] : []),
										"tab preview",
										escHint,
									]
								: [
										"↑↓ move",
										jump,
										...(items.length > 0 && item < items.length - 1 ? ["e last message"] : []),
										...(previous ? ["b jump back"] : []),
										"tab branches",
										escHint,
									];
						helpLines = wrapHints(hints, inner)
							.slice(0, maxHelp)
							.map((line) => theme.fg("dim", line));
					}
					const footer = [
						frame.divider(),
						...helpLines.map((line) => frame.row(line)),
						frame.bottom(),
					];
					const height = Math.max(0, maxLines - header.length - footer.length);
					let body: string[];
					if (inner < NARROW) {
						const lines = side === "left" ? left(inner, height) : right(inner, height);
						body = Array.from({ length: height }, (_, i) => frame.row(fit(lines[i] ?? "", inner)));
					} else {
						const leftWidth = Math.min(48, Math.floor(inner * 0.4));
						const rightWidth = inner - leftWidth - 3;
						const l = left(leftWidth, height);
						const r = right(rightWidth, height);
						body = Array.from(
							{ length: height },
							(_, i) =>
								frame.row(
									`${fit(l[i] ?? "", leftWidth)} ${theme.fg("dim", "│")} ${fit(r[i] ?? "", rightWidth)}`,
								),
						);
					}
					return [...header, ...body, ...footer].map((line) => truncateToWidth(line, width));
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
					if (data === "r" && rows[row]) {
						side = "left";
						renaming = true;
						renameId = rows[row].branch.id;
						rename.setValue(lookup.label(renameId) ?? "");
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
					else if (matchesKey(data, "left")) {
						if (words.length === 0 && side === "left") foldOrParent();
						else side = "left";
					} else if (matchesKey(data, "right")) {
						if (words.length === 0 && side === "left") expandOrChild();
						else side = "right";
					} else if (data === "h") side = "left";
					else if (data === "l") side = "right";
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

export default function (pi: ExtensionAPI) {
	// where the last jump started, also when it was made with /tree
	let previousId: string | null = null;
	pi.on("session_tree", (event) => {
		if (event.oldLeafId !== event.newLeafId) previousId = event.oldLeafId;
	});

	pi.registerCommand("branches", {
		description: "Browse the session tree, with foldable branches",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") return;
			const view: View = {};
			while (true) {
				const session = ctx.sessionManager;
				const entries = session.getEntries();
				const byId = new Map(entries.map((e) => [e.id, e]));
				const lookup: SessionLookup = {
					entries,
					entry: (id) => byId.get(id),
					label: (id) => session.getLabel(id),
				};
				const { roots, owner } = readTurns(entries);
				const top = readBranches(roots);
				if (top.length === 0) return ctx.ui.notify("Nothing here yet. Send a message first.", "info");

				const all = allBranches(top);
				const leaf = session.getLeafId();
				const here = leaf ? owner.get(leaf) : undefined;
				const active = all.find((b) => here && b.turns.includes(here));
				const previousTurn = previousId ? owner.get(previousId) : undefined;
				const previous = previousId && previousTurn ? { id: previousId, turn: previousTurn } : undefined;
				const action = await show(pi, ctx, lookup, top, active, previous, view);
				if (!action) return;
				view.last = action;

				// your own message is still a jump from here: it goes back in the editor
				if (!ctx.isIdle())
					return ctx.ui.notify("The agent is still working. Stop it or wait before jumping.", "warning");
				try {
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
