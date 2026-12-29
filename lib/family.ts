/**
 * Sessions related by forking. pi's /fork, /clone and --fork copy the history into a new file that names
 * its source in `parentSession`. Copied entries keep their ids, so merging the files gives one tree.
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type Related = { path: string; created: string; entries: any[]; ids: Set<string>; labels: Map<string, string> };

type Header = { type: string; timestamp?: string; parentSession?: string };

/** The first line of a session file, without reading the rest of it. */
function readHeader(path: string): Header | undefined {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const buffer = Buffer.alloc(16_384);
		const header = JSON.parse(buffer.toString("utf8", 0, readSync(fd, buffer)).split("\n", 1)[0]);
		return header?.type === "session" ? header : undefined;
	} catch {
		return undefined; // missing, empty or not a session
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

function readRelated(path: string, header: Header): Related | undefined {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
	const entries: any[] = [];
	const labels = new Map<string, string>();
	for (const line of text.split("\n")) {
		let entry: any;
		try {
			entry = JSON.parse(line);
		} catch {
			continue; // blank, or still being written by another pi
		}
		if (!entry?.id || entry.type === "session") continue;
		entries.push(entry);
		if (entry.type !== "label") continue;
		if (entry.label) labels.set(entry.targetId, entry.label);
		else labels.delete(entry.targetId);
	}
	return { path, created: header.timestamp ?? "", entries, ids: new Set(entries.map((e) => e.id)), labels };
}

/**
 * Every other session connected to `file` by forking: ancestors, descendants and their forks, oldest first.
 * shortcut: looks in the folders of this session and its ancestors; scan all session folders if forks into
 * other projects should show up too.
 */
export function relatedSessions(file: string, parentSession: string | undefined, sessionDir: string): Related[] {
	const self = resolve(file);
	const headers = new Map<string, Header>([[self, { type: "session", parentSession }]]);
	const dirs = new Set([resolve(sessionDir), dirname(self)]);
	for (let path = parentSession && resolve(parentSession); path && !headers.has(path); ) {
		const header = readHeader(path);
		dirs.add(dirname(path));
		if (!header) break;
		headers.set(path, header);
		path = header.parentSession && resolve(header.parentSession);
	}
	for (const dir of dirs) {
		let names: string[] = [];
		try {
			names = readdirSync(dir);
		} catch {
			// folder not created yet
		}
		for (const name of names) {
			const path = join(dir, name);
			if (!name.endsWith(".jsonl") || headers.has(path)) continue;
			const header = readHeader(path);
			if (header) headers.set(path, header);
		}
	}

	// a deleted parent still links its forks, so paths without a header count as links too
	const links = new Map<string, string[]>();
	const link = (a: string, b: string) => links.set(a, [...(links.get(a) ?? []), b]);
	for (const [path, header] of headers) {
		if (!header.parentSession) continue;
		const parent = resolve(header.parentSession);
		link(path, parent);
		link(parent, path);
	}
	const family = new Set([self]);
	for (const path of family) for (const next of links.get(path) ?? []) family.add(next);
	family.delete(self);

	return [...family]
		.flatMap((path) => {
			const header = headers.get(path);
			return (header && readRelated(path, header)) ?? [];
		})
		.sort((a, b) => a.created.localeCompare(b.created));
}

/** One entry per id, in the order they were written, with parents always before their children. */
export function mergeEntries(current: any[], related: Related[]): any[] {
	const written = new Map<string, number>();
	const merged: any[] = [];
	for (const entry of [...current, ...related.flatMap((s) => s.entries)]) {
		if (written.has(entry.id)) continue;
		// a fork rewrites labels with their old timestamp, which can be before their new parent's
		written.set(entry.id, Math.max(Date.parse(entry.timestamp) || 0, written.get(entry.parentId) ?? 0));
		merged.push(entry);
	}
	return merged.sort((a, b) => written.get(a.id)! - written.get(b.id)!);
}
