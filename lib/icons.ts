import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** `magus.<section>.icons` from user settings, then project settings; on by default. */
export function useNerdIcons(cwd: string, section: "files" | "branches"): boolean {
	let enabled = true;
	for (const file of [join(getAgentDir(), "settings.json"), join(cwd, ".pi", "settings.json")]) {
		try {
			const value = (
				JSON.parse(readFileSync(file, "utf8")) as { magus?: Record<string, { icons?: unknown } | undefined> }
			)?.magus?.[section]?.icons;
			if (typeof value === "boolean") enabled = value;
		} catch {
			// Missing or invalid settings files just keep the previous value.
		}
	}
	return enabled;
}
