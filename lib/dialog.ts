/**
 * Dialog contract for pi-magus extensions.
 *
 * Inline dialog (ctx.ui.custom without overlay): a linear flow or something
 * tightly coupled to the conversation. It replaces the composer area while the
 * transcript stays visible above. Examples: /answer, /loop setup.
 *
 * Popup dialog (overlay: true): browsing or showing all content up front, like
 * a legend. It floats centered over the transcript. Examples: /files,
 * /branches, /shortcuts.
 */
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type {
	Component,
	KeybindingsManager,
	OverlayOptions,
	ProgramStatus,
	TUI,
} from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export type DialogKind = "inline" | "popup";

export type DialogBlocked = {
	kind: NonNullable<ProgramStatus["kind"]>;
	message: string;
};

export type DialogFactory<T> = (
	tui: TUI,
	theme: Theme,
	keybindings: KeybindingsManager,
	done: (result: T) => void,
) => (Component & { dispose?(): void }) | Promise<Component & { dispose?(): void }>;

export const POPUP_OVERLAY: OverlayOptions = {
	anchor: "center",
	width: "80%",
	maxHeight: "80%",
	margin: 1,
};

/** Maximum rows pi-tui will render for an overlay, matching its maxHeight + margin clamp. */
export function popupMaxLines(tui: TUI, options: OverlayOptions = POPUP_OVERLAY): number {
	const rows = tui.terminal.rows;
	const height = options.maxHeight;
	const cap =
		typeof height === "number"
			? height
			: typeof height === "string" && height.endsWith("%")
				? Math.floor((rows * parseFloat(height)) / 100)
				: rows;
	const margin = typeof options.margin === "number" ? options.margin : 0;
	return Math.max(1, Math.min(cap, rows - margin * 2));
}

/** First index of a `visible`-row window that keeps `selected` on screen. */
export function scrollStart(selected: number, count: number, visible: number): number {
	if (visible <= 0 || count <= visible) return 0;
	return Math.max(0, Math.min(count - visible, selected - Math.floor(visible / 2)));
}

/** Pack hint labels into rows that fit `width`, breaking only between hints. */
export function wrapHints(hints: readonly string[], width: number): string[] {
	const max = Math.max(1, width);
	const lines: string[] = [];
	let line = "";
	for (const hint of hints) {
		const next = line ? `${line} · ${hint}` : hint;
		if (line && visibleWidth(next) > max) {
			lines.push(truncateToWidth(line, max, "…"));
			line = hint;
		} else {
			line = next;
		}
	}
	if (line) lines.push(truncateToWidth(line, max, "…"));
	return lines;
}

export function inlineDialog<T>(
	ctx: ExtensionContext,
	factory: DialogFactory<T>,
	options?: { blocked?: DialogBlocked },
): Promise<T> {
	return ctx.ui.custom<T>(factory, options?.blocked ? { blocked: options.blocked } : undefined);
}

export function popupDialog<T>(
	ctx: ExtensionContext,
	factory: DialogFactory<T>,
	options?: { blocked?: DialogBlocked; overlayOptions?: OverlayOptions },
): Promise<T> {
	return ctx.ui.custom<T>(factory, {
		overlay: true,
		overlayOptions: options?.overlayOptions ?? POPUP_OVERLAY,
		...(options?.blocked ? { blocked: options.blocked } : {}),
	});
}

/** Shared frame for both dialog kinds: rounded border, title row, dividers, footer. */
export function dialogFrame(theme: Pick<Theme, "fg">, width: number) {
	const safeWidth = Math.max(8, width);
	const innerWidth = safeWidth - 2;
	const edge = theme.fg("borderAccent", "│");
	const rule = (left: string, right: string, fill = "─") =>
		theme.fg("borderAccent", left + fill.repeat(Math.max(0, innerWidth)) + right);

	const row = (content = "", indent = 0): string => {
		const prefix = " ".repeat(1 + indent);
		const available = Math.max(0, innerWidth - visibleWidth(prefix) - 1);
		const text = truncateToWidth(content, available, "…");
		const rightPad = " ".repeat(Math.max(0, innerWidth - visibleWidth(prefix) - visibleWidth(text)));
		return `${edge}${prefix}${text}${rightPad}${edge}`;
	};

	return {
		width: safeWidth,
		innerWidth,
		contentWidth: Math.max(1, safeWidth - 4),
		edge,
		row,
		top: () => rule("╭", "╮"),
		divider: () => rule("├", "┤"),
		bottom: () => rule("╰", "╯"),
		blank: () => row(),
	};
}
