/**
 * /fork-split — fork this session into a new pi pane beside this one in Rex.
 *
 *   /fork-split               choose where to fork from, then open the pane to the right
 *   /fork-split d <prompt>    the same below (r, l, u for the other sides), starting the fork with that prompt
 *
 * The choice opens on Clone, which copies the whole session so the new pane
 * continues after the latest reply. Choosing one of your messages forks like
 * /fork: the new pane holds the history up to that message, without it.
 * The fork is a separate session, so both panes can go on independently.
 * Needs the `rex` CLI and a pi pane run by Rex (REX_BLOCK).
 */
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { rexSplit } from "../lib/rex-edit.ts";

const DIRECTIONS: Record<string, string> = { r: "right", right: "right", l: "left", left: "left", u: "above", up: "above", d: "below", down: "below", above: "above", below: "below" };
const CLONE = "Clone: the whole session, continuing after the latest reply";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("fork-split", {
		description: "Fork this session into a new pi pane in a Rex split: [r|d|l|u] [prompt]",
		handler: async (args, ctx) => {
			const block = process.env.REX_BLOCK;
			if (!block) return ctx.ui.notify("Not running inside Rex (REX_BLOCK is not set).", "error");
			const session = ctx.sessionManager;
			const file = session.getSessionFile();
			if (!file || !existsSync(file)) return ctx.ui.notify("Nothing to fork yet. Send a message first.", "info");

			const words = args.trim().split(/\s+/).filter(Boolean);
			const direction = words.find((w) => w in DIRECTIONS) ?? "right";
			const split = DIRECTIONS[direction];
			const prompt = words.filter((w) => !(w in DIRECTIONS)).join(" ");

			const text = (e: any) =>
				typeof e.message.content === "string"
					? e.message.content
					: e.message.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join(" ");
			// the first message has nothing before it to fork from; newest first, next to Clone
			const messages = session
				.getEntries()
				.filter((e: any) => e.type === "message" && e.message.role === "user" && e.parentId)
				.reverse();
			const labels = messages.map((e) => `Before: ${text(e).replace(/\s+/g, " ").slice(0, 120) || "(image)"}`);
			const chosen = await ctx.ui.select("Fork from where?", [CLONE, ...labels]);
			if (chosen === undefined) return;

			let cmd = [process.execPath, "--fork", file];
			const at = chosen === CLONE ? 0 : labels.indexOf(chosen);
			if (at > 0) {
				const forked = SessionManager.open(file, session.getSessionDir()).createBranchedSession(messages[at - 1].parentId as string);
				if (!forked) return ctx.ui.notify("Forking failed.", "error");
				cmd = [process.execPath, "--session", forked];
			}

			const r = await pi.exec("rex", rexSplit(block, ctx.cwd, "Fork", [...cmd, ...(prompt ? [prompt] : [])], split));
			if (r.code !== 0) return ctx.ui.notify(`rex split failed: ${(r.stderr || r.stdout).trim()}`, "error");
			ctx.ui.notify(`Forked this session into a new pane`, "info");
		},
	});
}
