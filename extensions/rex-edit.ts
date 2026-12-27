/**
 * /edit — open a file in your editor in a Rex split beside pi.
 *
 *   /edit src/a.ts:42   open at a line (tab completes paths and keeps going into directories; enter submits)
 *   /edit               pick from files the agent edited/wrote this session
 *   ctrl+shift+e        open the file the agent changed last, at the changed line
 *
 * Needs the `rex` CLI and a pi pane run by Rex (REX_BLOCK). Editor is $VISUAL, $EDITOR, or the first of vim, nvim, nano, vi on PATH.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import { relative } from "node:path";
import { completePaths, parseTarget, splitArgs } from "../lib/rex-edit.ts";
import type { Target } from "../lib/rex-edit.ts";

export default function (pi: ExtensionAPI) {
	const touched = new Map<string, Target>(); // insertion order = recency (re-set on every touch)

	pi.on("tool_result", (event) => {
		if (event.isError || (event.toolName !== "edit" && event.toolName !== "write")) return;
		const path = (event.input as { path?: string }).path;
		if (!path) return;
		const target = parseTarget(path, process.cwd());
		const line = (event.details as { firstChangedLine?: number } | undefined)?.firstChangedLine;
		touched.delete(target.path);
		touched.set(target.path, { path: target.path, line });
	});

	// pi's menu applies the pick on both Tab and Enter and then stops. In "/edit ..." we want Tab to keep
	// completing (reopen the menu inside a directory) and Enter to submit. The core editor can't be told, so
	// after it handles the key we replay one more key through stdin, tagged so we don't react to our own.
	let unsubscribe: (() => void) | undefined;
	let replaying = false;
	pi.on("session_start", (_e, ctx) => {
		unsubscribe?.();
		if (!ctx.hasUI) return;
		unsubscribe = ctx.ui.onTerminalInput((data) => {
			const tab = matchesKey(data, "tab");
			if (replaying || (!tab && !matchesKey(data, "enter")) || !ctx.ui.getEditorText().startsWith("/edit ")) return;
			const before = ctx.ui.getEditorText();
			setTimeout(() => {
				const after = ctx.ui.getEditorText();
				const replay = tab
					? after !== before && after.endsWith("/") ? "\t" : undefined // applied a directory: reopen the menu
					: after.startsWith("/edit ") ? "\r" : undefined; // menu swallowed Enter: submit
				if (!replay) return;
				replaying = true;
				process.stdin.emit("data", replay);
				replaying = false;
			}, 0);
			return undefined;
		});
	});
	pi.on("session_shutdown", () => unsubscribe?.());

	async function open(target: Target, notify: (m: string, t: "info" | "error") => void) {
		const block = process.env.REX_BLOCK;
		if (!block) return notify("Not running inside Rex (REX_BLOCK is not set).", "error");
		const editor =
			process.env.VISUAL ||
			process.env.EDITOR ||
			(await pi.exec("sh", ["-c", "command -v vim nvim nano vi | head -n 1"])).stdout.trim();
		if (!editor) return notify("No editor found. Set $EDITOR (or $VISUAL).", "error");
		const r = await pi.exec("rex", splitArgs(block, process.cwd(), editor, target));
		if (r.code !== 0) return notify(`rex split failed: ${(r.stderr || r.stdout).trim()}`, "error");
		notify(`Opened ${relative(process.cwd(), target.path)} in ${editor}`, "info");
	}

	const recent = () => [...touched.values()].reverse();

	pi.registerCommand("edit", {
		description: "Open a file in your editor in a Rex split (path[:line], or pick a file pi changed)",
		getArgumentCompletions: (prefix) => {
			const changed = recent().map((t) => relative(process.cwd(), t.path)).filter((p) => p.startsWith(prefix));
			const values = [...new Set([...changed, ...completePaths(prefix, process.cwd())])];
			return values.length ? values.map((value) => ({ value, label: value })) : null;
		},
		handler: async (args, ctx) => {
			if (args.trim()) return open(parseTarget(args, ctx.cwd), (m, t) => ctx.ui.notify(m, t));
			const files = recent();
			if (files.length === 0) return ctx.ui.notify("Usage: /edit path[:line]. No files changed by pi yet.", "info");
			const names = files.map((t) => relative(ctx.cwd, t.path));
			const pick = await ctx.ui.select("Edit which file?", names);
			if (pick !== undefined) await open(files[names.indexOf(pick)], (m, t) => ctx.ui.notify(m, t));
		},
	});

	pi.registerShortcut("ctrl+shift+e", {
		description: "Open the file pi changed last in your editor (Rex split)",
		handler: async (ctx) => {
			const last = recent()[0];
			if (!last) return ctx.ui.notify("pi hasn't changed any files yet.", "info");
			await open(last, (m, t) => ctx.ui.notify(m, t));
		},
	});
}
