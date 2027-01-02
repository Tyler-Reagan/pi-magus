import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseTarget } from "./rex-edit.ts";

export type FileItem = { path: string; status?: string };

export type FileTreeDir = {
	name: string;
	id: string;
	dirs: FileTreeDir[];
	files: FileItem[];
	changed: number;
	order: number;
};

export type StatusMeta = {
	letter: string;
	label: string;
	icon: string;
	color: "warning" | "success" | "error" | "accent" | "muted";
};

const STATUS_META: Record<string, StatusMeta> = {
	modified: { letter: "M", label: "modified", icon: "\uF040", color: "warning" },
	added: { letter: "A", label: "added", icon: "\uF055", color: "success" },
	deleted: { letter: "D", label: "deleted", icon: "\uF1F8", color: "error" },
	renamed: { letter: "R", label: "renamed", icon: "\uF061", color: "accent" },
	untracked: { letter: "?", label: "untracked", icon: "\uF059", color: "muted" },
	conflict: { letter: "!", label: "conflict", icon: "\uF071", color: "warning" },
};

const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/** Single-letter git badge, plain-English label, icon and theme color for a porcelain status. */
export function statusMeta(status?: string): StatusMeta | undefined {
	if (!status || !status.trim() || status === "!!") return undefined;
	const xy = status.padEnd(2);
	if (xy === "??") return STATUS_META.untracked;
	if (UNMERGED.has(xy)) return STATUS_META.conflict;
	if (xy.includes("R") || xy.includes("C")) return STATUS_META.renamed;
	if (xy[0] === "A") return STATUS_META.added;
	if (xy.includes("D")) return STATUS_META.deleted;
	return STATUS_META.modified;
}

const FILE_ICONS = {
	code: "\uF121",
	doc: "\uF15C",
	image: "\uF1C5",
	config: "\uF013",
	file: "\uF016",
} as const;

const CODE_EXT = new Set(
	"ts tsx js jsx mjs cjs py go rs java kt kts c h cc cpp hpp cs rb php sh bash zsh fish sql html htm css scss sass less vue svelte lua swift dart".split(
		" ",
	),
);
const DOC_EXT = new Set("md mdx txt rst pdf adoc org".split(" "));
const IMAGE_EXT = new Set("png jpg jpeg gif svg webp ico bmp tiff avif".split(" "));
const CONFIG_EXT = new Set("json jsonc yaml yml toml ini env xml lock properties conf config".split(" "));

/** Nerd Font icon for a file type, or "" when icons are off. */
export function fileIcon(path: string, nerd: boolean): string {
	if (!nerd) return "";
	const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
	const dot = base.lastIndexOf(".");
	const ext = dot > 0 ? base.slice(dot + 1) : "";
	if (CODE_EXT.has(ext)) return FILE_ICONS.code;
	if (DOC_EXT.has(ext)) return FILE_ICONS.doc;
	if (IMAGE_EXT.has(ext)) return FILE_ICONS.image;
	if (CONFIG_EXT.has(ext) || base.startsWith(".")) return FILE_ICONS.config;
	return FILE_ICONS.file;
}

/** Nerd Font folder icon (open or closed), or "" when icons are off. */
export function folderIcon(open: boolean, nerd: boolean): string {
	if (!nerd) return "";
	return open ? "\uF07C" : "\uF07B";
}

/** Directory tree for the file picker, keeping the incoming file priority within each folder. */
export function buildFileTree(files: FileItem[], cwd: string): FileTreeDir {
	const rank = new Map(files.map((file, i) => [file.path, i]));
	const root: FileTreeDir = { name: "", id: "", dirs: [], files: [], changed: 0, order: Infinity };
	for (const file of files) {
		const shown = displayPath(file.path, cwd);
		const parts = shown.startsWith("/") ? ["/", ...shown.slice(1).split("/").filter(Boolean)] : shown.split("/").filter(Boolean);
		let node = root;
		let id = "";
		for (const part of parts.slice(0, -1)) {
			id = !id ? part : id.endsWith("/") ? `${id}${part}` : `${id}/${part}`;
			let dir = node.dirs.find((child) => child.name === part);
			if (!dir) {
				dir = { name: part, id, dirs: [], files: [], changed: 0, order: Infinity };
				node.dirs.push(dir);
			}
			node = dir;
		}
		node.files.push(file);
	}
	const finish = (dir: FileTreeDir): void => {
		let order = Infinity;
		let changed = 0;
		for (const file of dir.files) {
			order = Math.min(order, rank.get(file.path) ?? Infinity);
			if (statusMeta(file.status)) changed++;
		}
		for (const child of dir.dirs) {
			finish(child);
			order = Math.min(order, child.order);
			changed += child.changed;
		}
		dir.order = order;
		dir.changed = changed;
		dir.dirs.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
		dir.files.sort((a, b) => (rank.get(a.path) ?? Infinity) - (rank.get(b.path) ?? Infinity));
	};
	finish(root);
	return root;
}

/** Paths from `git status --porcelain=1 -z`, mapped to their two-letter status. */
export function parseStatus(out: string, root: string): Map<string, string> {
	const status = new Map<string, string>();
	const fields = out.split("\0");
	for (let i = 0; i < fields.length; i++) {
		if (!fields[i]) continue;
		const xy = fields[i].slice(0, 2);
		status.set(resolve(root, fields[i].slice(3)), xy);
		if (/[RC]/.test(xy)) i++; // with -z the old path follows the new one
	}
	return status;
}

/** Values of `path` arguments in the session's tool calls, latest first. */
export function toolPaths(entries: readonly unknown[], cwd: string): string[] {
	const paths: string[] = [];
	for (const entry of entries as { message?: { role?: string; content?: unknown } }[]) {
		if (entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
		for (const block of entry.message.content) {
			const path = block.type === "toolCall" ? block.arguments?.path : undefined;
			if (typeof path === "string" && path) paths.push(parseTarget(path, cwd).path);
		}
	}
	return [...new Set(paths.reverse())];
}

/** One list without duplicates: changed files, then files pi touched (latest first), then the rest by path. */
export function mergeFiles(repo: string[], status: Map<string, string>, touched: string[]): FileItem[] {
	const recency = new Map(touched.map((path, i) => [path, i]));
	const rank = (path: string) => recency.get(path) ?? touched.length;
	return [...new Set([...status.keys(), ...touched, ...repo])]
		.map((path) => ({ path, status: status.get(path) }))
		.sort(
			(a, b) =>
				Number(!a.status) - Number(!b.status) || rank(a.path) - rank(b.path) || (a.path < b.path ? -1 : 1),
		);
}

/** Path as shown to the user: relative inside cwd, absolute outside it. */
export function displayPath(path: string, cwd: string): string {
	const rel = relative(cwd, path);
	return rel === ".." || rel.startsWith("../") ? path : rel;
}

/** Repo files with git status: changed files first, then files pi touched, then the rest. */
export async function listFiles(pi: ExtensionAPI, ctx: ExtensionContext): Promise<FileItem[]> {
	const touched = toolPaths(ctx.sessionManager.getBranch(), ctx.cwd).filter(
		(path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false,
	);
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

/** Prompt text with an @mention of `path` added at the end. */
export function addMention(text: string, path: string): string {
	const mention = /\s/.test(path) ? `@"${path}"` : `@${path}`;
	return `${text}${text && !/\s$/.test(text) ? " " : ""}${mention} `;
}
