import { relative, resolve } from "node:path";
import { parseTarget } from "./rex-edit.ts";

export type FileItem = { path: string; status?: string };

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

/** Prompt text with an @mention of `path` added at the end. */
export function addMention(text: string, path: string): string {
	const mention = /\s/.test(path) ? `@"${path}"` : `@${path}`;
	return `${text}${text && !/\s$/.test(text) ? " " : ""}${mention} `;
}
