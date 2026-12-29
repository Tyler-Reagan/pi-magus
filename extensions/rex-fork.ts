/**
 * /fork-split and /clone-split — /fork and /clone, but into a new pi pane in Rex,
 * leaving this session open.
 *
 *   /fork-split [r|l|u|d]    choose one of your messages; the new pane holds the history
 *                            before it, with the message in its editor, unsent
 *   /clone-split [r|l|u|d]   copy the active branch up to where you are now
 *
 * The pane opens to the right unless a direction is given.
 * Needs the `rex` CLI and a pi pane run by Rex (REX_BLOCK).
 */
import { SessionManager, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { existsSync, writeFileSync } from "node:fs";
import { rexSplit } from "../lib/rex-edit.ts";

const DIRECTIONS: Record<string, string> = { r: "right", right: "right", l: "left", left: "left", u: "above", up: "above", above: "above", d: "below", down: "below", below: "below" };
/** Carries the chosen message to the new pi, which puts it in its editor. */
const PREFILL = "PI_MAGUS_PREFILL";

const textOf = (content: any): string =>
	typeof content === "string" ? content : content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("");

/** A new session file holding the path to `leafId` (nothing when null), linked to `file`. */
function copySession(file: string, ctx: ExtensionCommandContext, leafId: string | null): string | undefined {
	const copy = SessionManager.open(file, ctx.sessionManager.getSessionDir(), ctx.cwd);
	if (leafId) copy.createBranchedSession(leafId);
	else copy.newSession({ parentSession: file });
	const path = copy.getSessionFile();
	// pi only writes a file once it has a reply; without this the new pi would lose the link to its parent
	if (path && !existsSync(path))
		writeFileSync(path, [copy.getHeader(), ...copy.getEntries()].map((e) => JSON.stringify(e)).join("\n") + "\n", { flag: "wx" });
	return path;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (event, ctx) => {
		const text = process.env[PREFILL];
		if (event.reason !== "startup" || text === undefined) return;
		delete process.env[PREFILL];
		ctx.ui.setEditorText(text);
	});

	/** Checks both commands share; undefined after telling the user what is wrong. */
	function prepare(command: string, args: string, ctx: ExtensionCommandContext) {
		const word = args.trim().toLowerCase() || "right";
		const split = Object.hasOwn(DIRECTIONS, word) ? DIRECTIONS[word] : undefined;
		const block = process.env.REX_BLOCK;
		const file = ctx.sessionManager.getSessionFile();
		if (!split) ctx.ui.notify(`Usage: /${command} [r|l|u|d]`, "error");
		else if (!block) ctx.ui.notify("Not running inside Rex (REX_BLOCK is not set).", "error");
		else if (!file || !existsSync(file)) ctx.ui.notify("Nothing to copy yet. Send a message first.", "info");
		else return { split, block, file };
	}

	async function open(ctx: ExtensionCommandContext, block: string, split: string, label: string, session: string, prefill?: string) {
		const env = prefill === undefined ? [] : ["env", `${PREFILL}=${prefill}`];
		const r = await pi.exec("rex", rexSplit(block, ctx.cwd, label, [...env, process.execPath, "--session", session], split));
		if (r.code !== 0) return ctx.ui.notify(`rex split failed: ${(r.stderr || r.stdout).trim()}`, "error");
		ctx.ui.notify(`${label} opened in a new pane`, "info");
	}

	pi.registerCommand("fork-split", {
		description: "Like /fork, in a new Rex pane: [r|l|u|d]",
		handler: async (args, ctx) => {
			const at = prepare("fork-split", args, ctx);
			if (!at) return;
			// the same messages /fork offers, newest first
			const messages = ctx.sessionManager
				.getEntries()
				.flatMap((e: any) => {
					const text = e.type === "message" && e.message.role === "user" ? textOf(e.message.content) : "";
					return text ? [{ parentId: e.parentId as string | null, text }] : [];
				})
				.reverse();
			if (messages.length === 0) return ctx.ui.notify("No messages to fork from", "info");
			// numbered, so that repeated messages stay distinct
			const labels = messages.map((m, i) => `${messages.length - i}. ${m.text.replace(/\s+/g, " ").slice(0, 120)}`);
			const chosen = await ctx.ui.select("Fork before which message?", labels);
			if (chosen === undefined) return;
			const message = messages[labels.indexOf(chosen)];
			const session = copySession(at.file, ctx, message.parentId);
			if (!session) return ctx.ui.notify("Forking failed.", "error");
			await open(ctx, at.block, at.split, "Fork", session, message.text);
		},
	});

	pi.registerCommand("clone-split", {
		description: "Like /clone, in a new Rex pane: [r|l|u|d]",
		handler: async (args, ctx) => {
			const at = prepare("clone-split", args, ctx);
			if (!at) return;
			const leaf = ctx.sessionManager.getLeafId();
			if (!leaf) return ctx.ui.notify("Nothing to clone yet", "info");
			const session = copySession(at.file, ctx, leaf);
			if (!session) return ctx.ui.notify("Cloning failed.", "error");
			await open(ctx, at.block, at.split, "Clone", session);
		},
	});
}
