import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { OverlayOptions, TUI } from "@earendil-works/pi-tui";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import {
	dialogFrame,
	inlineDialog,
	POPUP_OVERLAY,
	popupDialog,
	popupMaxLines,
	scrollStart,
	wrapHints,
	type DialogBlocked,
	type DialogFactory,
} from "../lib/dialog.ts";

const theme: Pick<Theme, "fg"> = { fg: (_color: string, text: string) => text };

function dialogFactory<T>(): DialogFactory<T> {
	return () => ({ render: () => [], invalidate() {} });
}

function recordingCtx<T>(result: T) {
	const calls: Array<{ factory: unknown; options: unknown }> = [];
	const ctx = {
		ui: {
			custom(factory: unknown, options: unknown) {
				calls.push({ factory, options });
				return Promise.resolve(result);
			},
		},
	} as unknown as ExtensionContext;
	return { ctx, calls };
}

test("inlineDialog opens without overlay and forwards blocked status", async () => {
	const factory = dialogFactory<string>();
	const plain = recordingCtx("ok");
	assert.equal(await inlineDialog(plain.ctx, factory), "ok");
	assert.equal(plain.calls.length, 1);
	assert.equal(plain.calls[0]!.factory, factory);
	assert.equal(plain.calls[0]!.options, undefined);

	const blocked: DialogBlocked = { kind: "question", message: "Pick one" };
	const blockedCtx = recordingCtx("ok");
	await inlineDialog(blockedCtx.ctx, factory, { blocked });
	assert.deepEqual(blockedCtx.calls[0]!.options, { blocked });
});

test("popupDialog uses centered overlay defaults and forwards custom options", async () => {
	assert.deepEqual(POPUP_OVERLAY, { anchor: "center", width: "80%", maxHeight: "80%", margin: 1 });

	const factory = dialogFactory<void>();
	const defaultCtx = recordingCtx(undefined);
	await popupDialog(defaultCtx.ctx, factory);
	assert.deepEqual(defaultCtx.calls[0]!.options, { overlay: true, overlayOptions: POPUP_OVERLAY });

	const blocked: DialogBlocked = { kind: "permission", message: "Allow access" };
	const overlayOptions: OverlayOptions = { anchor: "center", width: 60 };
	const customCtx = recordingCtx(undefined);
	await popupDialog(customCtx.ctx, factory, { blocked, overlayOptions });
	assert.deepEqual(customCtx.calls[0]!.options, { overlay: true, overlayOptions, blocked });
});

test("dialogFrame sizes content and draws rounded borders", () => {
	const frame = dialogFrame(theme, 20);
	assert.equal(frame.width, 20);
	assert.equal(frame.innerWidth, 18);
	assert.equal(frame.contentWidth, 16);
	assert.equal(frame.top(), `╭${"─".repeat(18)}╮`);
	assert.equal(frame.divider(), `├${"─".repeat(18)}┤`);
	assert.equal(frame.bottom(), `╰${"─".repeat(18)}╯`);
	assert.equal(frame.blank(), `│ ${" ".repeat(17)}│`);
});

test("dialogFrame clamps narrow widths to the smallest usable frame", () => {
	const frame = dialogFrame(theme, 3);
	assert.equal(frame.width, 8);
	assert.equal(frame.innerWidth, 6);
	assert.equal(frame.contentWidth, 4);
	assert.equal(frame.top(), `╭${"─".repeat(6)}╮`);
});

test("dialogFrame.row pads, indents and truncates to the inner width", () => {
	const frame = dialogFrame(theme, 20);
	assert.equal(frame.row("hello"), `│ hello${" ".repeat(12)}│`);
	assert.equal(frame.row("hi", 1), `│  hi${" ".repeat(14)}│`);
	assert.equal(stripTerminalSequences(dialogFrame(theme, 10).row("abcdefghij")), "│ abcde… │");
});

test("dialogFrame.row keeps highlighted content and pads by visible width", () => {
	const highlighted = "\x1b[7mselected\x1b[27m";
	const line = dialogFrame(theme, 20).row(highlighted);
	assert.equal(line, `│ ${highlighted}${" ".repeat(9)}│`);
	assert.equal(visibleWidth(line), 20);
});

test("scrollStart keeps the selected row inside the visible window", () => {
	assert.equal(scrollStart(0, 10, 5), 0);
	assert.equal(scrollStart(5, 10, 5), 3);
	assert.equal(scrollStart(9, 10, 5), 5);
	assert.equal(scrollStart(3, 3, 5), 0);
	assert.equal(scrollStart(3, 10, 0), 0);
});

test("popupMaxLines matches pi-tui overlay height and margin clamps", () => {
	const tui = (rows: number) => ({ terminal: { rows, columns: 80 } }) as unknown as TUI;
	assert.equal(popupMaxLines(tui(24)), 19);
	assert.equal(popupMaxLines(tui(24), { maxHeight: "90%", margin: 1 }), 21);
	assert.equal(popupMaxLines(tui(10)), 8);
	assert.equal(popupMaxLines(tui(3)), 1);
	assert.equal(popupMaxLines(tui(10), { maxHeight: 12, margin: 1 }), 8);
});

test("wrapHints breaks only between hints and stays within width", () => {
	assert.deepEqual(wrapHints([], 20), []);
	assert.deepEqual(wrapHints(["one", "two", "three"], 10), ["one · two", "three"]);
	assert.deepEqual(wrapHints(["a", "b", "c"], 1), ["a", "b", "c"]);
	const clipped = wrapHints(["verylonghint"], 4);
	assert.equal(clipped.length, 1);
	assert.ok(visibleWidth(clipped[0]!) <= 4);
	for (const line of wrapHints(["↑↓ move", "enter view", "Cmd+Shift+E edit", "esc close"], 22)) {
		assert.ok(visibleWidth(line) <= 22);
	}
});
