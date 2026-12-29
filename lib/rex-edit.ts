import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readdirSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { relative, resolve } from "node:path";

export type Target = { path: string; line?: number };
export type Notify = (message: string, type: "info" | "error") => void;

const expandHome = (p: string) => (p === "~" || p.startsWith("~/") ? homedir() + p.slice(1) : p);

/** Parse "src/a.ts", "src/a.ts:42" or "src/a.ts:42:7" relative to cwd. */
export function parseTarget(arg: string, cwd: string): Target {
	const m = arg.trim().match(/^(.*?):(\d+)(?::\d+)?$/);
	return m ? { path: resolve(cwd, expandHome(m[1])), line: Number(m[2]) } : { path: resolve(cwd, expandHome(arg.trim())) };
}

/** `rex split` argv that runs `cmd` in a pane to the right of `block`. */
export function rexSplit(block: string, cwd: string, label: string, cmd: string[], split = "right"): string[] {
	return ["split", "-b", block, `--split=${split}`, "--ratio", "50", "-c", cwd, "--label", label, "--json", "--", ...cmd];
}

/** `rex split` argv that opens the file in an editor pane beside `block`. */
export function splitArgs(block: string, cwd: string, editor: string, t: Target): string[] {
	// "+N file" is understood by vim, nvim, nano, emacs and micro; other editors just open the file.
	const goto = t.line ? [`+${t.line}`] : [];
	return rexSplit(block, cwd, "Edit", [...editor.split(/\s+/).filter(Boolean), ...goto, t.path]);
}

/** Run `cmd` in a pane beside pi. Reports failures through `notify`; true if the pane opened. */
export async function openSplit(pi: ExtensionAPI, label: string, cmd: string[], notify: Notify): Promise<boolean> {
	return runSplit(pi, (block) => rexSplit(block, process.cwd(), label, cmd), notify);
}

/** Open the file beside pi in $VISUAL, $EDITOR, or the first of vim, nvim, nano, vi on PATH. */
export async function openInEditor(pi: ExtensionAPI, target: Target, notify: Notify): Promise<void> {
	const editor =
		process.env.VISUAL ||
		process.env.EDITOR ||
		(await pi.exec("sh", ["-c", "command -v vim nvim nano vi | head -n 1"])).stdout.trim();
	if (!editor) return notify("No editor found. Set $EDITOR (or $VISUAL).", "error");
	const opened = await runSplit(pi, (block) => splitArgs(block, process.cwd(), editor, target), notify);
	if (opened) notify(`Opened ${relative(process.cwd(), target.path)} in ${editor}`, "info");
}

async function runSplit(pi: ExtensionAPI, args: (block: string) => string[], notify: Notify): Promise<boolean> {
	const block = process.env.REX_BLOCK;
	if (!block) {
		notify("Not running inside Rex (REX_BLOCK is not set).", "error");
		return false;
	}
	const r = await pi.exec("rex", args(block));
	if (r.code !== 0) notify(`rex split failed: ${(r.stderr || r.stdout).trim()}`, "error");
	return r.code === 0;
}

/** Entries of the directory named by `prefix` (relative to cwd) that start with its last segment; dirs end in "/". */
export function completePaths(prefix: string, cwd: string): string[] {
	if (/:\d*(:\d*)?$/.test(prefix)) return []; // typing a line number
	const slash = prefix.lastIndexOf("/") + 1;
	const dir = prefix.slice(0, slash);
	const base = prefix.slice(slash);
	let entries: Dirent[] = [];
	try {
		entries = readdirSync(resolve(cwd, expandHome(dir)), { withFileTypes: true });
	} catch {
		// missing or unreadable dir: only the aliases below can apply
	}
	// readdir never lists these, so offer them by hand
	const aliases = [base.startsWith("~") && !dir && "~/", base.startsWith(".") && dir + "../"].filter(
		(a): a is string => !!a && a.startsWith(prefix),
	);
	return [...aliases, ...entries
		.filter((e) => e.name.startsWith(base) && (base.startsWith(".") || !e.name.startsWith(".")) && e.name !== "node_modules")
		.map((e) => dir + e.name + (e.isDirectory() ? "/" : ""))
		.sort((a, b) => Number(b.endsWith("/")) - Number(a.endsWith("/")) || a.localeCompare(b))
		].slice(0, 50);
}
