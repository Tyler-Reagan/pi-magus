/**
 * /files — find a file and open it in a Rex split beside pi.
 *
 *   /files          browse changed files, files pi touched, and the rest of the repo (also Cmd+Shift+O)
 *   /files <path>   view any file in leaf
 *
 * In the picker: enter opens a folder or views a file, left/right folds folders, Cmd+Shift+E edits,
 * Cmd+Shift+R diffs, tab adds an @mention to the prompt. Type to search the whole tree.
 * Needs the `rex` and `leaf` CLIs and a pi pane run by Rex (REX_BLOCK).
 */
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, matchesKey, truncateToWidth, visibleWidth, type KeyId } from "@earendil-works/pi-tui";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { dialogFrame, popupDialog, popupMaxLines, scrollStart, wrapHints } from "../lib/dialog.ts";
import {
	addMention,
	buildFileTree,
	displayPath,
	fileIcon,
	folderIcon,
	mergeFiles,
	parseStatus,
	statusMeta,
	toolPaths,
} from "../lib/files.ts";
import type { FileItem, FileTreeDir } from "../lib/files.ts";
import { completePaths, openInEditor, openSplit, parseTarget } from "../lib/rex-edit.ts";
import { formatShortcut, getShortcut } from "../lib/shortcuts.ts";

type Action = "view" | "edit" | "diff" | "mention";
type Pick = { action: Action; file: FileItem };
type Row =
	| { kind: "dir"; dir: FileTreeDir; depth: number; expanded: boolean; parentId: string }
	| { kind: "file"; file: FileItem; depth: number; parentId: string };

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** `magus.files.icons` from user settings, then project settings; on by default. */
function useNerdIcons(cwd: string): boolean {
	let enabled = true;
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
		const rootName = basename(ctx.cwd) || ctx.cwd;
		const tree = buildFileTree(files, ctx.cwd);
		const matchText = (file: FileItem) => `${displayPath(file.path, ctx.cwd)} ${statusMeta(file.status)?.label ?? ""}`;
		return popupDialog<Pick | undefined>(
			ctx,
			(tui, theme, keys, done) => {
				const search = new Input();
				search.focused = true;
				const openDirs = new Set<string>();
				const expandChanged = (dir: FileTreeDir) => {
					for (const child of dir.dirs) {
						if (child.changed > 0) {
							openDirs.add(child.id);
							expandChanged(child);
						}
					}
				};
				expandChanged(tree);
				let query = "";
				let matched: FileItem[] = files;
				let rows: Row[] = [];
				let selected = 0;
				let pageRows = 10;
				let closed = false;
				const finish = (pick: Pick | undefined) => {
					if (closed) return;
					closed = true;
					done(pick);
				};
				const collect = (dir: FileTreeDir, depth: number, parentId: string, allExpanded: boolean, out: Row[]) => {
					for (const child of dir.dirs) {
						const expanded = allExpanded || openDirs.has(child.id);
						out.push({ kind: "dir", dir: child, depth, expanded, parentId });
						if (expanded) collect(child, depth + 1, child.id, allExpanded, out);
					}
					for (const file of dir.files) out.push({ kind: "file", file, depth, parentId });
				};
				const rebuild = (resetSelection: boolean) => {
					const active = query ? buildFileTree(matched, ctx.cwd) : tree;
					rows = [];
					collect(active, 0, "", Boolean(query), rows);
					if (resetSelection) {
						selected = query ? Math.max(0, rows.findIndex((row) => row.kind === "file")) : 0;
					} else {
						selected = Math.max(0, Math.min(selected, rows.length - 1));
					}
				};
				const refilter = () => {
					query = search.getValue();
					matched = query ? fuzzyFilter(files, query, matchText) : files;
					rebuild(true);
				};
				refilter();
				const currentFile = () => {
					const row = rows[selected];
					return row?.kind === "file" ? row.file : undefined;
				};
				const choose = (action: Action) => {
					const file = currentFile();
					if (file) finish({ action, file });
				};
				const selectable = (row: Row) => !query || row.kind === "file";
				const move = (delta: number) => {
					const step = Math.sign(delta);
					let left = Math.abs(delta);
					let index = selected;
					while (left > 0) {
						let next = index + step;
						while (next >= 0 && next < rows.length && !selectable(rows[next]!)) next += step;
						if (next < 0 || next >= rows.length) break;
						index = next;
						left--;
					}
					selected = index;
				};
				const toggleDir = () => {
					const row = rows[selected];
					if (!row || row.kind !== "dir" || query) return;
					if (openDirs.has(row.dir.id)) openDirs.delete(row.dir.id);
					else openDirs.add(row.dir.id);
					rebuild(false);
				};
				return {
					render: (width: number) => {
						const frame = dialogFrame(theme, width);
						const maxLines = popupMaxLines(tui);
						const contentWidth = frame.contentWidth;
						const titleText = query
							? `Files · ${rootName} · ${matched.length}/${files.length} matches`
							: `Files · ${rootName} · ${files.length}${changed ? ` (${changed} changed)` : ""}`;
						const title = theme.fg("accent", showIcons ? `${folderIcon(true, true)} ${titleText}` : titleText);
						const header = [
							frame.top(),
							frame.row(title),
							frame.divider(),
							...search.render(contentWidth).map((line) => frame.row(line)),
							frame.divider(),
						];
						const shortcuts = [
							`${formatShortcut(editKey)} edit`,
							`${formatShortcut(diffKey)} diff`,
							"tab @mention",
							"esc close",
						];
						const hints = search.getValue()
							? ["↑↓ move", "enter view", ...shortcuts]
							: ["↑↓ move", "enter open", "←→ fold", ...shortcuts];
						// Keep one list row visible; wrap hints instead of clipping them mid-hint.
						const maxHelp = Math.max(0, maxLines - header.length - 3);
						const helpLines = wrapHints(hints, contentWidth).slice(0, maxHelp);
						const footer = [
							frame.divider(),
							...helpLines.map((line) => frame.row(theme.fg("dim", line))),
							frame.bottom(),
						];
						const room = Math.max(0, maxLines - header.length - footer.length);
						const drawRow = (row: Row, isSelected: boolean): string => {
							const depthCols = Math.min(row.depth * 2, Math.max(0, contentWidth - 18));
							const indent = " ".repeat(depthCols);
							const marker = row.kind === "dir" ? (row.expanded ? "▾ " : "▸ ") : "  ";
							const iconText =
								row.kind === "dir"
									? folderIcon(row.expanded, showIcons)
									: fileIcon(row.file.path, showIcons);
							const icon = showIcons ? theme.fg("muted", iconText) + " " : "";
							const leadWidth = 2 + depthCols + 2 + (showIcons ? 2 : 0);
							let metaText = "";
							let metaColor: "warning" | "success" | "error" | "accent" | "muted" = "muted";
							if (row.kind === "dir") {
								if (row.dir.changed > 0) {
									metaText = contentWidth >= 48 ? `${row.dir.changed} changed` : String(row.dir.changed);
									metaColor = "warning";
								}
							} else {
								const meta = statusMeta(row.file.status);
								if (meta) {
									metaText =
										contentWidth >= 48
											? `${showIcons ? `${meta.icon} ` : ""}${meta.letter} ${meta.label}`
											: `${showIcons ? meta.icon : ""}${meta.letter}`;
									metaColor = meta.color;
								}
							}
							let meta = "";
							let metaWidth = 0;
							if (metaText && leadWidth + 4 + visibleWidth(metaText) <= contentWidth) {
								metaWidth = visibleWidth(metaText);
								meta = theme.fg(metaColor, metaText);
							}
							const rawName =
								row.kind === "dir"
									? row.dir.name
									: row.file.path.slice(row.file.path.lastIndexOf("/") + 1);
							const nameWidth = Math.max(1, contentWidth - leadWidth - metaWidth - (metaWidth ? 2 : 0));
							const name = truncateToWidth(rawName, nameWidth, "…");
							const nameStyled = isSelected
								? theme.fg("accent", theme.bold(name))
								: row.kind === "dir"
									? theme.fg("accent", name)
									: name;
							const gap = Math.max(0, contentWidth - leadWidth - visibleWidth(name) - metaWidth);
							const arrow = isSelected ? theme.fg("accent", theme.bold("› ")) : "  ";
							const line =
								arrow + indent + theme.fg("dim", marker) + icon + nameStyled + " ".repeat(gap) + meta;
							const remaining = contentWidth - visibleWidth(line);
							const filled = remaining > 0 ? line + " ".repeat(remaining) : line;
							return frame.row(isSelected ? theme.bg("selectedBg", filled) : filled);
						};
						const body: string[] = [];
						if (room > 0) {
							if (rows.length === 0) {
								body.push(frame.row(theme.fg("muted", query ? "No matching files." : "No files found.")));
							} else {
								const showScroll = rows.length > room && room >= 2;
								const visible = Math.max(1, room - (showScroll ? 1 : 0));
								pageRows = visible;
								const start = scrollStart(selected, rows.length, visible);
								for (let i = start; i < Math.min(rows.length, start + visible); i++) {
									body.push(drawRow(rows[i]!, i === selected));
								}
								if (showScroll) {
									body.push(frame.row(theme.fg("dim", `(${selected + 1}/${rows.length})`), 1));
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
						if (!search.getValue()) {
							if (matchesKey(data, "right")) {
								const row = rows[selected];
								if (row?.kind === "dir") {
									if (!row.expanded) {
										openDirs.add(row.dir.id);
										rebuild(false);
									} else if (selected + 1 < rows.length) {
										selected++;
									}
									tui.requestRender();
									return;
								}
							} else if (matchesKey(data, "left")) {
								const row = rows[selected];
								if (row) {
									if (row.kind === "dir" && row.expanded) {
										openDirs.delete(row.dir.id);
										rebuild(false);
									} else if (row.parentId) {
										const parent = rows.findIndex((r) => r.kind === "dir" && r.dir.id === row.parentId);
										if (parent >= 0) selected = parent;
									}
									tui.requestRender();
									return;
								}
							}
						}
						if (rows.length > 0) {
							if (keys.matches(data, "tui.select.up")) move(-1);
							else if (keys.matches(data, "tui.select.down")) move(1);
							else if (keys.matches(data, "tui.select.pageUp")) move(-pageRows);
							else if (keys.matches(data, "tui.select.pageDown")) move(pageRows);
							else if (keys.matches(data, "tui.select.confirm")) {
								const row = rows[selected];
								if (row?.kind === "dir") {
									toggleDir();
									tui.requestRender();
									return;
								}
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
