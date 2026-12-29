import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

export type ShortcutId =
	| "help.open"
	| "files.open"
	| "edit.open"
	| "files.edit"
	| "files.diff"
	| "websearch.curate"
	| "websearch.activity"
	| "todo.collapse";

export type ShortcutScope = "global" | "picker";

export interface ShortcutDef {
	id: ShortcutId;
	label: string;
	defaultKey: string;
	scope: ShortcutScope;
	source: "magus" | "web" | "todo";
}

export interface ShortcutView extends ShortcutDef {
	key: string;
}

export interface BuiltinBinding {
	action: string;
	description: string;
	keys: string[];
}

export const SHORTCUT_DEFS: readonly ShortcutDef[] = [
	{ id: "help.open", label: "Open shortcut help", defaultKey: "super+shift+h", scope: "global", source: "magus" },
	{ id: "files.open", label: "Open files picker", defaultKey: "super+shift+o", scope: "global", source: "magus" },
	{ id: "edit.open", label: "Open last changed file", defaultKey: "super+shift+e", scope: "global", source: "magus" },
	{ id: "files.edit", label: "Files picker: edit in editor", defaultKey: "super+shift+e", scope: "picker", source: "magus" },
	{ id: "files.diff", label: "Files picker: diff in Rex split", defaultKey: "super+shift+r", scope: "picker", source: "magus" },
	{ id: "websearch.curate", label: "Review pending web search", defaultKey: "super+shift+b", scope: "global", source: "web" },
	{ id: "websearch.activity", label: "Toggle web activity", defaultKey: "super+shift+j", scope: "global", source: "web" },
	{ id: "todo.collapse", label: "Toggle todo collapse", defaultKey: "super+shift+l", scope: "global", source: "todo" },
];

const MODIFIER_ALIASES: Record<string, string> = {
	cmd: "super",
	command: "super",
	super: "super",
	meta: "super",
	ctrl: "ctrl",
	control: "ctrl",
	alt: "alt",
	opt: "alt",
	option: "alt",
	shift: "shift",
};

const MODIFIER_ORDER = ["super", "ctrl", "alt", "shift"] as const;
const MODIFIER_DISPLAY: Record<string, string> = { super: "Cmd", ctrl: "Ctrl", alt: "Alt", shift: "Shift" };

const SPECIAL_KEYS = new Set([
	"escape",
	"enter",
	"tab",
	"space",
	"backspace",
	"delete",
	"insert",
	"clear",
	"home",
	"end",
	"pageup",
	"pagedown",
	"up",
	"down",
	"left",
	"right",
	...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);
const SYMBOL_KEYS = new Set("`-=[]\\;',./!@#$%^&*()_+|~{}:<>?".split(""));
const BASE_ALIASES: Record<string, string> = { esc: "escape", return: "enter" };
const KEY_DISPLAY: Record<string, string> = {
	escape: "Esc",
	enter: "Enter",
	tab: "Tab",
	space: "Space",
	backspace: "Backspace",
	delete: "Delete",
	insert: "Insert",
	clear: "Clear",
	home: "Home",
	end: "End",
	pageup: "PageUp",
	pagedown: "PageDown",
	up: "Up",
	down: "Down",
	left: "Left",
	right: "Right",
};

type ParseResult = { ok: true; key: string } | { ok: false; error: string };

function parseKey(raw: string, requireCombo: boolean): ParseResult {
	const parts = raw.trim().split("+").map((part) => part.trim());
	if (parts.some((part) => part.length === 0)) return { ok: false, error: "Invalid key format." };
	const baseRaw = parts.pop()!.toLowerCase();
	const base = BASE_ALIASES[baseRaw] ?? baseRaw;
	const validBase =
		/^[a-z0-9]$/.test(base) || SPECIAL_KEYS.has(base) || (base.length === 1 && SYMBOL_KEYS.has(base));
	if (!validBase) return { ok: false, error: `Unsupported key: ${baseRaw || "(empty)"}` };

	const modifiers = new Set<string>();
	for (const part of parts) {
		const alias = part.toLowerCase();
		if (!Object.hasOwn(MODIFIER_ALIASES, alias)) return { ok: false, error: `Unsupported modifier: ${part}` };
		const modifier = MODIFIER_ALIASES[alias];
		if (modifiers.has(modifier)) return { ok: false, error: `Duplicate modifier: ${part}` };
		modifiers.add(modifier);
	}
	if (requireCombo && !modifiers.has("super") && !modifiers.has("ctrl") && !modifiers.has("alt") && !/^f([1-9]|1[0-2])$/.test(base)) {
		return { ok: false, error: "Include Cmd, Ctrl or Alt (Shift alone would block typing)." };
	}
	const key = [...MODIFIER_ORDER.filter((m) => modifiers.has(m)), base].join("+");
	return { ok: true, key };
}

export function parseShortcut(raw: string): ParseResult {
	return parseKey(raw, true);
}

export function formatShortcut(key: string): string {
	if (key === "off") return "Off";
	const parsed = parseKey(key, false);
	const canonical = parsed.ok ? parsed.key : key.trim().toLowerCase();
	const parts = canonical.split("+");
	const base = parts.pop() ?? "";
	const modifiers = parts.map((part) => MODIFIER_DISPLAY[part] ?? part);
	let shownBase = KEY_DISPLAY[base];
	if (!shownBase) {
		if (/^f([1-9]|1[0-2])$/.test(base)) shownBase = base.toUpperCase();
		else if (/^[a-z]$/.test(base)) shownBase = base.toUpperCase();
		else shownBase = base;
	}
	return [...modifiers, shownBase].join("+");
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readConfig(path: string): Record<string, unknown> {
	if (!existsSync(path)) return {};
	const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
	if (!isObject(parsed)) throw new Error(`${path} must contain a JSON object`);
	return parsed;
}

function writeConfig(path: string, value: Record<string, unknown>): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

function nestedConfig(root: Record<string, unknown>, field: string, path: string): Record<string, unknown> {
	const value = root[field];
	if (value === undefined) return {};
	if (!isObject(value)) throw new Error(`"${field}" in ${path} is not an object`);
	return value;
}

function agentDir(): string {
	return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

function ownConfigPath(): string {
	return join(agentDir(), "pi-magus-shortcuts.json");
}

function webConfigPath(): string {
	const explicit = process.env.PI_CODING_AGENT_DIR?.trim();
	if (explicit) return join(explicit, "web-search.json");
	const xdg = process.env.XDG_CONFIG_HOME?.trim();
	if (xdg) {
		const xdgPath = join(xdg, "pi", "web-search.json");
		if (existsSync(xdgPath)) return xdgPath;
		const legacy = join(homedir(), ".pi", "web-search.json");
		if (existsSync(legacy)) return legacy;
		return xdgPath;
	}
	const current = join(agentDir(), "web-search.json");
	if (existsSync(current)) return current;
	const legacy = join(homedir(), ".pi", "web-search.json");
	if (existsSync(legacy)) return legacy;
	return current;
}

function todoConfigPath(): string {
	const xdg = process.env.XDG_CONFIG_HOME?.trim();
	let configRoot = join(homedir(), ".config");
	if (xdg) {
		const expanded = xdg === "~" ? homedir() : xdg.startsWith("~/") ? join(homedir(), xdg.slice(2)) : xdg;
		if (isAbsolute(expanded)) configRoot = expanded;
	}
	const xdgPath = join(configRoot, "rpiv-todo", "config.json");
	if (existsSync(xdgPath)) return xdgPath;
	const legacyPath = join(homedir(), ".config", "rpiv-todo", "config.json");
	return existsSync(legacyPath) ? legacyPath : xdgPath;
}

function rawShortcut(def: ShortcutDef): unknown {
	try {
		if (def.source === "magus") {
			const root = readConfig(ownConfigPath());
			const shortcuts = root.shortcuts;
			return isObject(shortcuts) ? shortcuts[def.id] : undefined;
		}
		if (def.source === "web") {
			const root = readConfig(webConfigPath());
			const shortcuts = root.shortcuts;
			const field = def.id === "websearch.curate" ? "curate" : "activity";
			return isObject(shortcuts) ? shortcuts[field] : undefined;
		}
		return readConfig(todoConfigPath()).collapseKey;
	} catch {
		return undefined;
	}
}

export function getShortcut(id: ShortcutId): string {
	const def = SHORTCUT_DEFS.find((item) => item.id === id);
	if (!def) throw new Error(`Unknown shortcut: ${id}`);
	const raw = rawShortcut(def);
	if (def.source === "todo" && typeof raw === "string" && raw.trim().toLowerCase() === "off") return "off";
	if (typeof raw === "string") {
		const parsed = parseShortcut(raw);
		if (parsed.ok) return parsed.key;
	}
	return def.defaultKey;
}

export function getShortcutViews(): ShortcutView[] {
	return SHORTCUT_DEFS.map((def) => ({ ...def, key: getShortcut(def.id) }));
}

export function setShortcut(id: ShortcutId, key: string): void {
	const def = SHORTCUT_DEFS.find((item) => item.id === id);
	if (!def) throw new Error(`Unknown shortcut: ${id}`);
	const parsed = parseShortcut(key);
	if (!parsed.ok) throw new Error(parsed.error);
	const normalized = parsed.key;

	if (def.source === "magus") {
		const path = ownConfigPath();
		const root = readConfig(path);
		const shortcuts = nestedConfig(root, "shortcuts", path);
		// Own config accepts Cmd on read; Pi's own keybindings syntax still requires super.
		root.shortcuts = { ...shortcuts, [def.id]: formatShortcut(normalized) };
		writeConfig(path, root);
		return;
	}
	if (def.source === "web") {
		const path = webConfigPath();
		const root = readConfig(path);
		const shortcuts = nestedConfig(root, "shortcuts", path);
		const field = def.id === "websearch.curate" ? "curate" : "activity";
		// pi-web-access passes this string straight to Pi, which only understands super.
		root.shortcuts = { ...shortcuts, [field]: normalized };
		writeConfig(path, root);
		return;
	}
	const path = todoConfigPath();
	const root = readConfig(path);
	// opensec-pi-todo passes collapseKey straight to Pi, which only understands super.
	root.collapseKey = normalized;
	writeConfig(path, root);
}

export function findConflicts(
	id: ShortcutId,
	key: string,
	views: readonly ShortcutView[],
	builtins: readonly BuiltinBinding[],
): string[] {
	const target = parseShortcut(key);
	if (!target.ok) return [];
	const conflicts: string[] = [];
	const seen = new Set<string>();
	for (const view of views) {
		if (view.id === id) continue;
		const other = parseShortcut(view.key);
		if (!other.ok || other.key !== target.key) continue;
		const label = `${view.label} (${formatShortcut(view.key)})`;
		if (seen.has(label)) continue;
		seen.add(label);
		conflicts.push(label);
	}
	for (const builtin of builtins) {
		const matches = builtin.keys.some((builtinKey) => {
			const parsed = parseShortcut(builtinKey);
			return parsed.ok && parsed.key === target.key;
		});
		if (!matches) continue;
		const label = `Pi: ${builtin.description}`;
		if (seen.has(label)) continue;
		seen.add(label);
		conflicts.push(label);
	}
	return conflicts;
}
