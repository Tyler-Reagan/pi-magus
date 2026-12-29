/**
 * /shortcuts — list and rebind pi-magus extension shortcuts.
 *
 * Shows only Pi extension shortcuts (not Rex or macOS), warns before conflicting
 * rebinds, and saves each shortcut back to the config file that owns it.
 * Changes apply after /reload.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getKeybindings, Input, matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Keybinding, KeyId } from "@earendil-works/pi-tui";
import { dialogFrame, popupDialog, popupMaxLines } from "../lib/dialog.ts";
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
	"Branches: ↑↓/j/k move · Tab/←→ switch side · Enter jump · Space fold · / search · r rename · b back · e end · Esc close",
	"/edit and /files prompts: Tab completes paths · Enter submits",
];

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

function openDialog(ctx: ExtensionContext) {
	if (ctx.mode !== "tui") return ctx.ui.notify("/shortcuts needs the terminal UI.", "error");

	return popupDialog<void>(ctx, (tui, theme, _keys, done) => {
		let views = getShortcutViews();
		let selected = 0;
		let editing: ShortcutView | null = null;
		let input: Input | null = null;
		let conflicts: string[] = [];
		let confirming = false;
		let error = "";
		let notice = "";

		const wrapRows = (text: string, width: number) =>
			wrapTextWithAnsi(text, Math.max(8, width)).slice(0, 8);

		const recomputeConflicts = () => {
			if (!editing || !input) return;
			const raw = input.getValue().trim();
			const parsed = parseShortcut(raw === "" ? editing.defaultKey : raw);
			if (!parsed.ok) {
				conflicts = [];
				return;
			}
			conflicts = findConflicts(editing.id, parsed.key, views, piBuiltins());
		};

		const startEdit = (view: ShortcutView) => {
			editing = view;
			input = new Input({
				prompt: "",
				placeholder: `New shortcut (empty resets to ${formatShortcut(view.defaultKey)})`,
				placeholderStyle: (text) => theme.fg("dim", text),
			});
			input.focused = true;
			conflicts = [];
			confirming = false;
			error = "";
			notice = "";
			recomputeConflicts();
		};

		const save = (key: string) => {
			if (!editing) return;
			try {
				setShortcut(editing.id, key);
				notice = `Saved ${editing.label}: ${formatShortcut(key)}. Run /reload to apply.`;
				views = getShortcutViews();
				editing = null;
				input = null;
				conflicts = [];
				confirming = false;
				error = "";
			} catch (err) {
				error = err instanceof Error ? err.message : String(err);
			}
		};

		const submitEdit = () => {
			if (!editing || !input) return;
			const raw = input.getValue().trim();
			const parsed = parseShortcut(raw === "" ? editing.defaultKey : raw);
			if (!parsed.ok) {
				error = parsed.error;
				conflicts = [];
				confirming = false;
				return;
			}
			error = "";
			if (parsed.key === editing.key) {
				cancelEdit();
				return;
			}
			recomputeConflicts();
			if (conflicts.length > 0 && !confirming) {
				confirming = true;
				return;
			}
			save(parsed.key);
		};

		const cancelEdit = () => {
			editing = null;
			input = null;
			conflicts = [];
			confirming = false;
			error = "";
		};

		return {
			invalidate() {
				input?.invalidate();
			},
			render(width: number): string[] {
				const frame = dialogFrame(theme, width);
				const lines = [
					frame.top(),
					frame.row(theme.fg("accent", theme.bold("Pi shortcuts"))),
					frame.row(theme.fg("dim", "Pi extensions only · Rex and macOS shortcuts live elsewhere")),
					frame.divider(),
				];
				const header = [
					frame.top(),
					frame.row(theme.fg("accent", theme.bold("Pi shortcuts"))),
					frame.row(theme.fg("dim", "Pi extensions only · Rex and macOS shortcuts live elsewhere")),
					frame.divider(),
				];
				const body: string[] = [];
				if (editing && input) {
					body.push(frame.divider());
					body.push(frame.row(theme.fg("accent", `Rebind: ${editing.label}`)));
					for (const line of input.render(frame.contentWidth)) body.push(frame.row(line));
					for (const conflict of conflicts) body.push(frame.row(theme.fg("warning", conflict), 1));
					if (error) {
						for (const wrapped of wrapRows(`Error: ${error}`, frame.contentWidth - 2)) {
							body.push(frame.row(theme.fg("error", wrapped), 1));
						}
					}
				} else {
					const keyWidth = Math.max(12, ...views.map((view) => formatShortcut(view.key).length));
					views.forEach((view, index) => {
						const isSelected = index === selected;
						const prefix = isSelected ? "› " : "  ";
						const row = `${prefix}${formatShortcut(view.key).padEnd(keyWidth)}  ${view.label}`;
						const colored = isSelected ? theme.fg("accent", theme.bold(row)) : row;
						body.push(frame.row(isSelected ? theme.bg("selectedBg", colored) : colored));
					});
					if (views.length === 0) body.push(frame.row(theme.fg("muted", "No extension shortcuts found.")));
					if (notice) body.push(frame.row(theme.fg("success", notice)));
					body.push(frame.divider(), frame.row(theme.fg("dim", "Fixed contextual keys")));
					for (const row of FIXED_ROWS) {
						for (const wrapped of wrapRows(row, frame.contentWidth - 2)) {
							body.push(frame.row(theme.fg("dim", wrapped), 1));
						}
					}
				}
				const help = editing
					? confirming
						? "Conflict — Enter save anyway · Esc back · type to change"
						: "Enter save · Esc cancel · empty resets to default"
					: "↑↓ move · Enter rebind · Esc close";
				const footer = [frame.divider(), frame.row(theme.fg("dim", help)), frame.bottom()];
				const maxBody = Math.max(0, popupMaxLines(tui) - header.length - footer.length);
				return [...header, ...body.slice(0, maxBody), ...footer].map((line) => truncateToWidth(line, width));
			},
			handleInput(data: string) {
				if (matchesKey(data, "ctrl+c")) {
					done();
					return;
				}
				if (editing && input) {
					if (confirming) {
						if (matchesKey(data, "enter")) {
							submitEdit();
							return tui.requestRender();
						}
						if (matchesKey(data, "escape")) {
							confirming = false;
							return tui.requestRender();
						}
						confirming = false;
					}
					if (matchesKey(data, "escape")) {
						cancelEdit();
						return tui.requestRender();
					}
					if (matchesKey(data, "enter")) {
						submitEdit();
						return tui.requestRender();
					}
					input.handleInput(data);
					error = "";
					recomputeConflicts();
					return tui.requestRender();
				}

				if (matchesKey(data, "escape")) {
					done();
					return;
				}
				if (views.length === 0) return;
				if (matchesKey(data, "up") || data === "k") selected = Math.max(0, selected - 1);
				else if (matchesKey(data, "down") || data === "j")
					selected = Math.min(views.length - 1, selected + 1);
				else if (matchesKey(data, "enter")) {
					startEdit(views[selected]!);
				}
				tui.requestRender();
			},
		};
	});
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
