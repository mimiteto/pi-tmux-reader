import { test } from "node:test";
import assert from "node:assert/strict";
import { registerRenderer, toDetails } from "../src/render.ts";
import { inventory } from "./fixtures.ts";

const theme: any = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t };
const pane = inventory()[1]!;
const details = toDetails([
	{ request: "dev:server", label: "dev:1", scope: "window", lines: 1000, capturedAt: "", panes: [{ pane, text: "x", lineCount: 12 }] },
]);

function render(expanded: boolean, content: unknown = "FULL CAPTURE BODY") {
	let renderer: any;
	registerRenderer({ registerMessageRenderer: (_t: string, r: any) => (renderer = r) } as any, "tmux-reader");
	const component = renderer(
		{ customType: "tmux-reader", content, details },
		{ expanded, outputPad: 1, keyHint: (_k: string, d: string) => `ctrl+o ${d}`, keyText: () => "ctrl+o" },
		theme,
	);
	return component.render(200).join("\n");
}

test("toDetails keeps only what the renderer shows", () => {
	assert.deepEqual(details, {
		captures: [{ label: "dev:1", scope: "window", lines: 1000, panes: [{ label: "dev:1.0", command: "zsh", lineCount: 12 }] }],
		totalPanes: 1,
		totalLines: 12,
	});
});

test("collapsed view shows a summary, not the body", () => {
	const out = render(false);
	assert.match(out, /tmux-reader 1 pane\(s\), 12 lines attached/);
	assert.match(out, /dev:1\.0 zsh \(12 lines\)/);
	assert.doesNotMatch(out, /FULL CAPTURE BODY/);
});

test("expanded view shows the captured text, from string or block content", () => {
	assert.match(render(true), /FULL CAPTURE BODY/);
	assert.match(render(true, [{ type: "text", text: "BLOCK BODY" }]), /BLOCK BODY/);
});
