import { test } from "node:test";
import assert from "node:assert/strict";
import { contentText, registerRenderer } from "../src/render.ts";

const theme: any = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t };

function render(expanded: boolean) {
	let renderer: any;
	registerRenderer({ registerMessageRenderer: (_t: string, r: any) => (renderer = r) } as any, "tmux-reader");
	const component = renderer(
		{
			customType: "tmux-reader",
			content: "FULL CAPTURE BODY",
			details: {
				captures: [{ request: "dev:1", label: "dev:1", scope: "window", lines: 1000, capturedAt: "", panes: [{ paneId: "%2", label: "dev:1.0", command: "node", lineCount: 12 }] }],
				totalPanes: 1,
				totalLines: 12,
			},
		},
		{ expanded, outputPad: 1, keyHint: (_k: string, d: string) => `ctrl+o ${d}`, keyText: () => "ctrl+o" },
		theme,
	);
	return component.render(200).join("\n");
}

test("collapsed view shows a summary, not the body", () => {
	const out = render(false);
	assert.match(out, /tmux-reader 1 pane\(s\), 12 lines attached/);
	assert.match(out, /dev:1\.0 node \(12 lines\)/);
	assert.doesNotMatch(out, /FULL CAPTURE BODY/);
});

test("expanded view shows the captured text", () => {
	assert.match(render(true), /FULL CAPTURE BODY/);
});

test("contentText handles string and block content", () => {
	assert.equal(contentText("a"), "a");
	assert.equal(contentText([{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }]), "a\n\nb");
});
