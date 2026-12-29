/**
 * Which session each running pi has open, so two of them don't write to the same file unnoticed.
 * pi doesn't track this itself. One file per process, named by pid, holding the session path.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function markOpen(dir: string, session: string | undefined, pid = process.pid): void {
	const marker = join(dir, String(pid));
	if (!session) return rmSync(marker, { force: true });
	mkdirSync(dir, { recursive: true });
	writeFileSync(marker, resolve(session));
}

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM"; // running, but not ours to signal
	}
}

/** Whether another running pi has this session open. Clears what crashed ones left behind. */
export function isOpenElsewhere(dir: string, session: string): boolean {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return false; // nothing recorded yet
	}
	let open = false;
	for (const name of names) {
		const pid = Number(name);
		if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
		const marker = join(dir, name);
		if (!isRunning(pid)) {
			rmSync(marker, { force: true });
			continue;
		}
		try {
			if (readFileSync(marker, "utf8") === resolve(session)) open = true;
		} catch {
			// that pi quit just now
		}
	}
	return open;
}
