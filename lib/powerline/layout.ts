import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { RenderedSegment, SegmentTone } from "./segments.ts";

export interface BarStyler {
	fg(tone: SegmentTone, text: string): string;
	sep(text: string): string;
}

const SEP = "  ";
const SEP_WIDTH = visibleWidth(SEP);

/**
 * Keep as many segments as fit within `width`, dropping lowest-priority segments
 * first while preserving the original left-to-right display order.
 */
export function fitSegments(segments: readonly RenderedSegment[], width: number): RenderedSegment[] {
	if (width <= 0 || segments.length === 0) return [];
	const kept = segments.map((seg, index) => ({ seg, index, w: visibleWidth(seg.text) }));
	const totalWidth = () => kept.reduce((acc, item) => acc + item.w, 0) + Math.max(0, kept.length - 1) * SEP_WIDTH;

	while (kept.length > 1 && totalWidth() > width) {
		let dropAt = 0;
		for (let i = 1; i < kept.length; i++) {
			if (kept[i].seg.priority < kept[dropAt].seg.priority) dropAt = i;
		}
		kept.splice(dropAt, 1);
	}

	return kept.map((item) => item.seg);
}

/** Render a single powerline status row fitted to `width`. */
export function renderBar(segments: readonly RenderedSegment[], width: number, styler: BarStyler): string {
	if (width <= 0) return "";
	const usable = Math.max(1, width - 2); // 1-char horizontal margin on each side
	const fitted = fitSegments(segments, usable);
	if (fitted.length === 0) return "";

	const sep = styler.sep(SEP);
	const body = fitted.map((seg) => styler.fg(seg.tone, seg.text)).join(sep);
	return ` ${truncateToWidth(body, usable, "…")}`;
}
