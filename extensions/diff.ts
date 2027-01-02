/**
 * /diff — view git diffs of the locally modified files in a Rex split (leaf diff).
 *
 * Picker lists only files with git status (same list /files marks). enter opens that
 * file's diff; the first row shows every local change at once. Needs `rex` and `leaf`.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { dialogFrame, popupDialog, popupMaxLines, scrollStart } from "../lib/dialog.ts";
import { displayPath, listFiles, statusMeta } from "../lib/files.ts";
import type { FileItem } from "../lib/files.ts";
import { openSplit } from "../lib/rex-edit.ts";

type Row = { label: string; file?: FileItem };

export default function (pi: ExtensionAPI) {
	async function pick(ctx: ExtensionContext, changed: FileItem[]): Promise<Row | undefined> {
		const rows: Row[] = [{ label: `All changes (${changed.length})` }, ...changed.map((file) => ({ label: "", file }))];
		return popupDialog<Row | undefined>(
			ctx,
			(tui, theme, keys, done) => {
				let selected = 0;
				let pageRows = 10;
				let closed = false;
				const finish = (row: Row | undefined) => {
					if (closed) return;
					closed = true;
					done(row);
				};
				const move = (delta: number) => {
					selected = Math.max(0, Math.min(rows.length - 1, selected + delta));
				};
				return {
					render: (width: number) => {
						const frame = dialogFrame(theme, width);
						const maxLines = popupMaxLines(tui);
						const titleText = `Diff · ${basename(ctx.cwd) || ctx.cwd} · ${changed.length} changed`;
						const header = [
							frame.top(),
							frame.row(theme.fg("accent", titleText)),
							frame.divider(),
						];
						const footer = [
							frame.divider(),
							frame.row(theme.fg("dim", "↑↓ move · enter diff · esc close")),
							frame.bottom(),
						];
						const room = Math.max(0, maxLines - header.length - footer.length);
						const body: string[] = [];
						if (room > 0) {
							const showScroll = rows.length > room && room >= 2;
							const visible = Math.max(1, room - (showScroll ? 1 : 0));
							pageRows = visible;
							const start = scrollStart(selected, rows.length, visible);
							for (let i = start; i < Math.min(rows.length, start + visible); i++) {
								const row = rows[i]!;
								const isSelected = i === selected;
								const arrow = isSelected ? theme.fg("accent", theme.bold("› ")) : "  ";
								const meta = row.file ? statusMeta(row.file.status) : undefined;
								const badge = meta ? theme.fg(meta.color, `${meta.letter} `) : "";
								const name = row.file ? displayPath(row.file.path, ctx.cwd) : row.label;
								const raw = arrow + badge + (isSelected ? theme.fg("accent", theme.bold(name)) : name);
								const cut = truncateToWidth(raw, frame.contentWidth, "…");
								const filled = cut + " ".repeat(Math.max(0, frame.contentWidth - visibleWidth(cut)));
								body.push(frame.row(isSelected ? theme.bg("selectedBg", filled) : filled));
							}
							if (showScroll) body.push(frame.row(theme.fg("dim", `(${selected + 1}/${rows.length})`), 1));
						}
						return [...header, ...body, ...footer].map((line) => truncateToWidth(line, width));
					},
					invalidate() {},
					handleInput(data: string) {
						if (closed) return;
						if (keys.matches(data, "tui.select.cancel")) return finish(undefined);
						if (keys.matches(data, "tui.select.up")) move(-1);
						else if (keys.matches(data, "tui.select.down")) move(1);
						else if (keys.matches(data, "tui.select.pageUp")) move(-pageRows);
						else if (keys.matches(data, "tui.select.pageDown")) move(pageRows);
						else if (keys.matches(data, "tui.select.confirm")) return finish(rows[selected]);
						tui.requestRender();
					},
				};
			},
			{ blocked: { kind: "question", message: "Diff" } },
		);
	}

	pi.registerCommand("diff", {
		description: "View git diffs of locally modified files in a Rex split",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") return ctx.ui.notify("/diff needs the terminal UI.", "error");
			const changed = (await listFiles(pi, ctx)).filter((file) => statusMeta(file.status));
			if (changed.length === 0) return ctx.ui.notify("Working tree clean.", "info");
			const picked = await pick(ctx, changed);
			if (!picked) return;
			const path = picked.file?.path;
			// leaf rejects the path of a deleted file, so show the whole diff, which includes it
			const args = path && existsSync(path) ? [path] : [];
			await openSplit(pi, ctx.cwd, "Diff", ["leaf", "diff", ...args], (m, t) => ctx.ui.notify(m, t));
		},
	});
}
