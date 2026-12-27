/**
 * /fork-split — fork this session into a new pi pane beside this one in Rex.
 *
 *   /fork-split              fork the whole session
 *   /fork-split <prompt>     fork it and start the fork with that prompt
 *
 * The fork is a separate session (`pi --fork`), so both panes can go on independently.
 * Needs the `rex` CLI and a pi pane run by Rex (REX_BLOCK).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { rexSplit } from "../lib/rex-edit.ts";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("fork-split", {
		description: "Fork this session into a new pi pane in a Rex split (optional prompt to start it with)",
		handler: async (args, ctx) => {
			const block = process.env.REX_BLOCK;
			if (!block) return ctx.ui.notify("Not running inside Rex (REX_BLOCK is not set).", "error");
			const file = ctx.sessionManager.getSessionFile();
			if (!file || !existsSync(file)) return ctx.ui.notify("Nothing to fork yet. Send a message first.", "info");
			const prompt = args.trim();
			const cmd = [process.execPath, "--fork", file, ...(prompt ? [prompt] : [])];
			const r = await pi.exec("rex", rexSplit(block, ctx.cwd, "Fork", cmd));
			if (r.code !== 0) return ctx.ui.notify(`rex split failed: ${(r.stderr || r.stdout).trim()}`, "error");
			ctx.ui.notify("Forked this session into a new pane", "info");
		},
	});
}
