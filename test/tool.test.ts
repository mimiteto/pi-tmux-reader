import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fitCaptures, registerTool, tailWithin, TOOL_NAME } from "../src/tool.ts";
import type { PaneInfo } from "../src/tmux.ts";
import { inventory } from "./fixtures.ts";

function setup(content: (id: string) => string, panes: PaneInfo[] = inventory()) {
	let tool: any;
	const calls: string[][] = [];
	const run = async (args: string[]) => {
		calls.push(args);
		if (args[0] === "list-panes")
			return panes
				.map((p) => [p.sessionName, p.sessionId, p.windowIndex, p.windowName, p.windowId, 0, p.paneIndex, p.paneId, 0, p.command, p.title, p.height, p.width, p.historySize].join("\x1f"))
				.join("\n");
		if (args[0] === "capture-pane") return content(args[args.indexOf("-t") + 1]!);
		throw new Error(`unexpected ${args[0]}`);
	};
	registerTool({ registerTool: (t: any) => (tool = t) } as any, run, {});
	return { tool, calls };
}

test("tool schema exposes no write capability", () => {
	const { tool } = setup(() => "");
	assert.equal(tool.name, TOOL_NAME);
	assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ["lines", "target"]);
});

test("no target lists the inventory", async () => {
	const { tool } = setup(() => "");
	const r = await tool.execute("id", {}, undefined);
	assert.match(r.content[0].text, /dev:1  "server"/);
});

test("reads a window with the default 1000 lines", async () => {
	const { tool, calls } = setup((id) => `hello from ${id}\n`);
	const r = await tool.execute("id", { target: "dev:server" }, undefined);
	assert.match(r.content[0].text, /hello from %2[\s\S]*hello from %3/);
	assert.equal(r.details.truncated, false);
	assert.ok(calls.some((c) => c[0] === "capture-pane" && c.at(-1) === "-1040"));
});

test("lines: 'all' and numbers", async () => {
	const { tool, calls } = setup(() => "x\n");
	await tool.execute("id", { target: "dev:0", lines: "all" }, undefined);
	assert.equal(calls.at(-1)!.at(-1), "-");
	await tool.execute("id", { target: "dev:0", lines: 5000 }, undefined);
	assert.equal(calls.at(-1)!.at(-1), "-5040");
});

test("oversized output keeps recent lines per pane and saves the full capture", async () => {
	const big = Array.from({ length: 10000 }, (_, i) => `row ${i}`).join("\n");
	const { tool } = setup(() => big);
	const r = await tool.execute("id", { target: "dev:server", lines: "all" }, undefined);
	assert.equal(r.details.truncated, true);
	const text: string = r.content[0].text;
	assert.match(text, /row 9999/);
	assert.match(text, /earlier line\(s\) of this pane omitted/);
	assert.equal((text.match(/<tmux_pane /g) ?? []).length, 2, "both panes kept");
	const full = await readFile(r.details.fullOutputPath, "utf8");
	assert.match(full, /row 0\n/);
});

test("tailWithin respects line and byte budgets", () => {
	assert.deepEqual(tailWithin("a\nb\nc", 2, 100), { text: "b\nc", dropped: 1 });
	assert.deepEqual(tailWithin("aaaa\nbbbb", 10, 6), { text: "bbbb", dropped: 1 });
	assert.equal(fitCaptures([], 10, 10).truncated, false);
});

test("bad targets reject with a helpful error", async () => {
	const { tool } = setup(() => "");
	await assert.rejects(tool.execute("id", { target: "dev:nope" }, undefined), /window "nope" not found/);
});
