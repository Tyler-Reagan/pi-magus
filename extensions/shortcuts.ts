/**
 * /shortcuts — list and rebind pi-magus extension shortcuts.
 *
 * Shows only Pi extension shortcuts (not Rex or macOS), warns before conflicting
 * rebinds, and saves each shortcut back to the config file that owns it.
 * Changes apply after /reload.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getKeybindings, type Keybinding, type KeyId } from "@earendil-works/pi-tui";
import {
	findConflicts,
	formatShortcut,
	getShortcut,
	getShortcutViews,
	parseShortcut,
	setShortcut,
	type BuiltinBinding,
	type ShortcutView,
} from "../lib/shortcuts.ts";

const FIXED_ROWS = [
	"Files picker: Enter view · Tab add @mention · Esc close · ↑/↓ move",
	"Branches overlay: ↑↓/j/k move · Tab/←→ switch side · Enter jump · Space fold · / search · r rename · b back · e end · Esc close",
	"/edit and /files prompts: Tab completes paths · Enter submits",
];

type Row = { label: string; view?: ShortcutView };

function piBuiltins(): BuiltinBinding[] {
	const kb = getKeybindings();
	const out: BuiltinBinding[] = [];
	for (const action of Object.keys(kb.getResolvedBindings())) {
		const binding = action as Keybinding;
		const keys = kb.getKeys(binding);
		if (keys.length === 0) continue;
		out.push({ action, description: kb.getDefinition(binding)?.description ?? action, keys: keys.map(String) });
	}
	return out;
}

function rowsFor(views: readonly ShortcutView[]): Row[] {
	const width = Math.max(12, ...views.map((view) => formatShortcut(view.key).length));
	const rows: Row[] = views.map((view) => ({
		label: `${formatShortcut(view.key).padEnd(width)}  ${view.label}`,
		view,
	}));
	rows.push({ label: "Fixed contextual keys (reference)…" });
	return rows;
}

async function openDialog(ctx: ExtensionContext) {
	if (ctx.mode !== "tui") return ctx.ui.notify("/shortcuts needs the terminal UI.", "error");
	while (true) {
		const views = getShortcutViews();
		const rows = rowsFor(views);
		const choice = await ctx.ui.select("Pi shortcuts — select one to rebind, Esc to close", rows.map((row) => row.label));
		if (choice === undefined) return;
		const row = rows.find((item) => item.label === choice);
		if (!row) continue;
		if (!row.view) {
			const detail = await ctx.ui.select("Fixed contextual keys (Esc to go back)", [...FIXED_ROWS, "Back"]);
			if (detail === undefined || detail === "Back") continue;
			continue;
		}

		const view = row.view;
		const input = await ctx.ui.input(
			`New shortcut for ${view.label}`,
			`${formatShortcut(view.key)} · empty resets to ${formatShortcut(view.defaultKey)}`,
		);
		if (input === undefined) continue;
		const parsed = parseShortcut(input.trim() === "" ? view.defaultKey : input);
		if (!parsed.ok) {
			ctx.ui.notify(parsed.error, "error");
			continue;
		}
		const current = parseShortcut(view.key);
		if (current.ok && current.key === parsed.key) continue;

		const conflicts = findConflicts(view.id, parsed.key, views, piBuiltins());
		if (conflicts.length > 0) {
			const save = await ctx.ui.confirm(
				`Conflict with ${formatShortcut(parsed.key)}`,
				`Also used by:\n${conflicts.map((item) => `• ${item}`).join("\n")}\n\nSave anyway?`,
			);
			if (!save) continue;
		}

		try {
			setShortcut(view.id, parsed.key);
			ctx.ui.notify(`Saved ${view.label}: ${formatShortcut(parsed.key)}. Run /reload to apply.`, "info");
		} catch (err) {
			ctx.ui.notify(`Could not save shortcut: ${err instanceof Error ? err.message : String(err)}`, "error");
		}
	}
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("shortcuts", {
		description: "List and change extension keyboard shortcuts",
		handler: async (_args, ctx) => openDialog(ctx),
	});
	pi.registerShortcut(getShortcut("help.open") as KeyId, {
		description: "List and change extension keyboard shortcuts",
		handler: async (ctx) => openDialog(ctx),
	});
}
