/**
 * /files — find a file and open it in a Rex split beside pi.
 *
 *   /files          pick from changed files, files pi touched, and the rest of the repo (also Cmd+Shift+O)
 *   /files <path>   view any file in leaf
 *
 * In the picker: enter views in leaf, Cmd+Shift+E edits, Cmd+Shift+R diffs, tab adds an @mention to the prompt.
 * Needs the `rex` and `leaf` CLIs and a pi pane run by Rex (REX_BLOCK).
 */
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, matchesKey, truncateToWidth, visibleWidth, type KeyId } from "@earendil-works/pi-tui";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { dialogFrame, popupDialog, popupMaxLines, scrollStart, wrapHints } from "../lib/dialog.ts";
import { addMention, displayPath, fileIcon, mergeFiles, parseStatus, statusMeta, toolPaths } from "../lib/files.ts";
import type { FileItem } from "../lib/files.ts";
import { completePaths, openInEditor, openSplit, parseTarget } from "../lib/rex-edit.ts";
import { formatShortcut, getShortcut } from "../lib/shortcuts.ts";

type Action = "view" | "edit" | "diff" | "mention";
type Pick = { action: Action; file: FileItem };

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** `magus.files.icons` from project settings, then user settings; off by default. */
function useNerdIcons(cwd: string): boolean {
	let enabled = false;
	for (const file of [join(getAgentDir(), "settings.json"), join(cwd, ".pi", "settings.json")]) {
		try {
			const value = (JSON.parse(readFileSync(file, "utf8")) as { magus?: { files?: { icons?: unknown } } })?.magus
				?.files?.icons;
			if (typeof value === "boolean") enabled = value;
		} catch {
			// Missing or invalid settings files just keep the previous value.
		}
	}
	return enabled;
}

export default function (pi: ExtensionAPI) {
	const openKey = getShortcut("files.open") as KeyId;
	const editKey = getShortcut("files.edit") as KeyId;
	const diffKey = getShortcut("files.diff") as KeyId;

	async function listFiles(ctx: ExtensionContext): Promise<FileItem[]> {
		const touched = toolPaths(ctx.sessionManager.getBranch(), ctx.cwd).filter(isFile);
		// --show-cdup rather than --show-toplevel: that one resolves symlinks, so paths wouldn't match pi's
		const top = await pi.exec("git", ["rev-parse", "--show-cdup"], { cwd: ctx.cwd });
		if (top.code !== 0) return mergeFiles([], new Map(), touched);
		const root = resolve(ctx.cwd, top.stdout.trim());
		const [tracked, status] = await Promise.all([
			pi.exec("git", ["ls-files", "-z"], { cwd: root }),
			pi.exec("git", ["status", "--porcelain=1", "-z", "--untracked-files=all"], { cwd: root }),
		]);
		const failed = [tracked, status].find((r) => r.code !== 0);
		if (failed) ctx.ui.notify(`git failed: ${failed.stderr.trim()}`, "error");
		const repo = tracked.stdout.split("\0").filter(Boolean).map((p) => resolve(root, p));
		return mergeFiles(repo, parseStatus(status.stdout, root), touched);
	}

	function pick(ctx: ExtensionContext, files: FileItem[]): Promise<Pick | undefined> {
		const showIcons = useNerdIcons(ctx.cwd);
		const changed = files.filter((file) => statusMeta(file.status)).length;
		const hasStatus = changed > 0;
		const statusCol = hasStatus ? (showIcons ? 3 : 2) : 0;
		const iconCol = showIcons ? 2 : 0;
		const leadCol = 2 + statusCol + iconCol;
		const matchText = (file: FileItem) => `${displayPath(file.path, ctx.cwd)} ${statusMeta(file.status)?.label ?? ""}`;
		const hints = [
			"↑↓ move",
			"enter view",
			`${formatShortcut(editKey)} edit`,
			`${formatShortcut(diffKey)} diff`,
			"tab @mention",
			"esc close",
		];
		return popupDialog<Pick | undefined>(
			ctx,
			(tui, theme, keys, done) => {
				const search = new Input();
				search.focused = true;
				let filtered: FileItem[] = [];
				let selected = 0;
				let pageRows = 10;
				let closed = false;
				const finish = (pick: Pick | undefined) => {
					if (closed) return;
					closed = true;
					done(pick);
				};
				const choose = (action: Action) => {
					const file = filtered[selected];
					if (file) finish({ action, file });
				};
				const refilter = () => {
					filtered = fuzzyFilter(files, search.getValue(), matchText);
					selected = 0;
				};
				refilter();
				return {
					render: (width: number) => {
						const frame = dialogFrame(theme, width);
						const maxLines = popupMaxLines(tui);
						const title = changed
							? `Files (${files.length} · ${changed} changed)`
							: `Files (${files.length})`;
						const header = [
							frame.top(),
							frame.row(theme.fg("accent", title)),
							frame.divider(),
							...search.render(frame.contentWidth).map((line) => frame.row(line)),
							frame.divider(),
						];
						// Keep one list row visible; wrap hints instead of clipping them mid-hint.
						const maxHelp = Math.max(0, maxLines - header.length - 3);
						const helpLines = wrapHints(hints, frame.contentWidth).slice(0, maxHelp);
						const footer = [
							frame.divider(),
							...helpLines.map((line) => frame.row(theme.fg("dim", line))),
							frame.bottom(),
						];
						const room = Math.max(0, maxLines - header.length - footer.length);
						const body: string[] = [];
						if (room > 0) {
							if (filtered.length === 0) {
								body.push(frame.row(theme.fg("muted", "No matching files.")));
							} else {
								const showScroll = filtered.length > room && room >= 2;
								const visible = Math.max(1, room - (showScroll ? 1 : 0));
								pageRows = visible;
								const start = scrollStart(selected, filtered.length, visible);
								for (let i = start; i < Math.min(filtered.length, start + visible); i++) {
									const file = filtered[i]!;
									const isSelected = i === selected;
									const meta = statusMeta(file.status);
									const arrow = isSelected ? theme.fg("accent", theme.bold("› ")) : "  ";
									const badgeText = meta ? `${showIcons ? meta.icon : ""}${meta.letter}` : "";
									const badge =
										statusCol === 0
											? ""
											: meta
												? theme.fg(meta.color, badgeText) + " ".repeat(statusCol - (showIcons ? 2 : 1))
												: " ".repeat(statusCol);
									const icon = showIcons ? theme.fg("muted", fileIcon(file.path, true)) + " " : "";
									const label = truncateToWidth(
										displayPath(file.path, ctx.cwd),
										Math.max(1, frame.contentWidth - leadCol),
										"…",
									);
									const shown = isSelected ? theme.fg("accent", theme.bold(label)) : label;
									const pad = " ".repeat(Math.max(0, frame.contentWidth - leadCol - visibleWidth(label)));
									const line = arrow + badge + icon + shown + pad;
									body.push(frame.row(isSelected ? theme.bg("selectedBg", line) : line));
								}
								if (showScroll) {
									body.push(frame.row(theme.fg("dim", `(${selected + 1}/${filtered.length})`), 1));
								}
							}
						}
						return [...header, ...body, ...footer].map((line) => truncateToWidth(line, width));
					},
					invalidate: () => search.invalidate(),
					handleInput(data: string) {
						if (closed) return;
						if (matchesKey(data, editKey)) return choose("edit");
						if (matchesKey(data, diffKey)) return choose("diff");
						if (matchesKey(data, "tab")) return choose("mention");
						if (keys.matches(data, "tui.select.cancel")) return finish(undefined);
						if (filtered.length > 0) {
							if (keys.matches(data, "tui.select.up")) selected = Math.max(0, selected - 1);
							else if (keys.matches(data, "tui.select.down"))
								selected = Math.min(filtered.length - 1, selected + 1);
							else if (keys.matches(data, "tui.select.pageUp"))
								selected = Math.max(0, selected - pageRows);
							else if (keys.matches(data, "tui.select.pageDown"))
								selected = Math.min(filtered.length - 1, selected + pageRows);
							else if (keys.matches(data, "tui.select.confirm")) {
								choose("view");
								return;
							}
						}
						const before = search.getValue();
						search.handleInput(data);
						if (search.getValue() !== before) refilter();
						tui.requestRender();
					},
				};
			},
			{ blocked: { kind: "question", message: "Files" } },
		);
	}

	async function run({ action, file }: Pick, ctx: ExtensionContext) {
		const notify = (m: string, t: "info" | "error") => ctx.ui.notify(m, t);
		const name = displayPath(file.path, ctx.cwd);
		if (action === "mention") return ctx.ui.setEditorText(addMention(ctx.ui.getEditorText(), name));
		const exists = existsSync(file.path);
		if (action === "diff") {
			if (!file.status) return notify(`${name} has no changes to diff.`, "info");
			// leaf rejects the path of a deleted file, so show the whole diff, which includes it
			return openSplit(pi, "Diff", ["leaf", "diff", ...(exists ? [file.path] : [])], notify);
		}
		if (!exists) return notify(`${name} was deleted. Use ${formatShortcut(diffKey)} to see the diff.`, "info");
		if (action === "edit") return openInEditor(pi, { path: file.path }, notify);
		return openSplit(pi, "View", ["leaf", "open", file.path], notify);
	}

	async function browse(ctx: ExtensionContext) {
		if (ctx.mode !== "tui") return ctx.ui.notify("/files needs the terminal UI.", "error");
		const files = await listFiles(ctx);
		if (files.length === 0) return ctx.ui.notify("No files found. Open one with /files <path>.", "info");
		const picked = await pick(ctx, files);
		if (picked) await run(picked, ctx);
	}

	pi.registerCommand("files", {
		description: "Find a file to view, edit or diff in a Rex split (or view a path)",
		getArgumentCompletions: (prefix) => {
			const values = completePaths(prefix, process.cwd());
			return values.length ? values.map((value) => ({ value, label: value })) : null;
		},
		handler: async (args, ctx) => {
			if (!args.trim()) return browse(ctx);
			const { path } = parseTarget(args, ctx.cwd);
			if (!isFile(path)) return ctx.ui.notify(`Not a file: ${displayPath(path, ctx.cwd)}`, "error");
			await run({ action: "view", file: { path } }, ctx);
		},
	});

	pi.registerShortcut(openKey, { description: "Find a file to view, edit or diff", handler: browse });
}
