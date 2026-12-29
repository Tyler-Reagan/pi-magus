/**
 * /files — find a file and open it in a Rex split beside pi.
 *
 *   /files          pick from changed files, files pi touched, and the rest of the repo (also Cmd+Shift+O)
 *   /files <path>   view any file in leaf
 *
 * In the picker: enter views in leaf, Cmd+Shift+E edits, Cmd+Shift+R diffs, tab adds an @mention to the prompt.
 * Needs the `rex` and `leaf` CLIs and a pi pane run by Rex (REX_BLOCK).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, matchesKey, SelectList, truncateToWidth, type KeyId } from "@earendil-works/pi-tui";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { dialogFrame, popupDialog, popupMaxLines } from "../lib/dialog.ts";
import { addMention, displayPath, mergeFiles, parseStatus, toolPaths } from "../lib/files.ts";
import type { FileItem } from "../lib/files.ts";
import { completePaths, openInEditor, openSplit, parseTarget } from "../lib/rex-edit.ts";
import { formatShortcut, getShortcut } from "../lib/shortcuts.ts";

type Action = "view" | "edit" | "diff" | "mention";
type Pick = { action: Action; file: FileItem };

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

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
		const byPath = new Map(files.map((f) => [f.path, f]));
		const items = files.map((f) => ({
			value: f.path,
			label: `${f.status ?? "  "} ${displayPath(f.path, ctx.cwd)}`,
		}));
		return popupDialog<Pick | undefined>(ctx, (tui, theme, _keys, done) => {
			const search = new Input();
			search.focused = true;
			// 8 chrome rows + one SelectList scroll-info row; leave the rest for items
			const maxVisible = Math.max(3, Math.min(12, popupMaxLines(tui) - 9));
			let list: SelectList;
			const choose = (action: Action) => {
				const file = byPath.get(list.getSelectedItem()?.value ?? "");
				if (file) done({ action, file });
			};
			const filter = () => {
				list = new SelectList(fuzzyFilter(items, search.getValue(), (i) => i.label), maxVisible, {
					selectedPrefix: (s) => theme.fg("accent", s),
					selectedText: (s) => theme.fg("accent", s),
					description: (s) => theme.fg("muted", s),
					scrollInfo: (s) => theme.fg("dim", s),
					noMatch: (s) => theme.fg("warning", s),
				});
				list.onSelect = () => choose("view");
				list.onCancel = () => done(undefined);
			};
			filter();
			const help = `enter view · ${formatShortcut(editKey)} edit · ${formatShortcut(diffKey)} diff · tab @mention · esc close`;
			return {
				render: (width: number) => {
					const frame = dialogFrame(theme, width);
					const lines = [frame.top(), frame.row(theme.fg("accent", `Files (${files.length})`)), frame.divider()];
					for (const line of search.render(frame.contentWidth)) lines.push(frame.row(line));
					lines.push(frame.divider());
					for (const line of list.render(frame.contentWidth)) lines.push(frame.row(line));
					lines.push(frame.divider(), frame.row(theme.fg("dim", help)), frame.bottom());
					return lines.map((line) => truncateToWidth(line, width));
				},
				invalidate: () => list.invalidate(),
				handleInput(data: string) {
					if (matchesKey(data, editKey)) return choose("edit");
					if (matchesKey(data, diffKey)) return choose("diff");
					if (matchesKey(data, "tab")) return choose("mention");
					const before = search.getValue();
					list.handleInput(data); // acts only on its own keys: move, enter, esc
					search.handleInput(data);
					if (search.getValue() !== before) filter();
					tui.requestRender();
				},
			};
		});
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
