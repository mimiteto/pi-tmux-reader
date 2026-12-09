import { test } from "node:test";
import assert from "node:assert/strict";
import { createTmuxReader, CUSTOM_TYPE, COMMAND } from "../src/index.ts";
import type { PaneInfo } from "../src/tmux.ts";
import { inventory } from "./fixtures.ts";

type Handler = (event: any, ctx: any) => Promise<any>;

function harness(panes: PaneInfo[] = inventory(), env: NodeJS.ProcessEnv = {}) {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, any>();
	const tools = new Map<string, any>();
	const sent: Array<{ message: any; options: any }> = [];
	const notes: Array<{ msg: string; level?: string }> = [];
	const widgets: Array<string[] | undefined> = [];
	const tmuxCalls: string[][] = [];
	const pi: any = {
		on: (name: string, h: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
		registerCommand: (name: string, c: any) => commands.set(name, c),
		registerTool: (t: any) => tools.set(t.name, t),
		registerMessageRenderer: () => {},
		sendMessage: (message: any, options: any) => sent.push({ message, options }),
	};
	const ctx: any = {
		hasUI: true,
		signal: undefined,
		ui: {
			notify: (msg: string, level?: string) => notes.push({ msg, level }),
			setWidget: (_k: string, content: string[] | undefined) => widgets.push(content),
		},
	};
	const run = async (args: string[]) => {
		tmuxCalls.push(args);
		if (args[0] === "list-panes")
			return panes
				.map((p) => [p.sessionName, p.sessionId, p.windowIndex, p.windowName, p.windowId, 0, p.paneIndex, p.paneId, 0, p.command, p.title, p.height, p.width, p.historySize].join("\x1f"))
				.join("\n");
		if (args[0] === "capture-pane") return `content of ${args[args.indexOf("-t") + 1]}\n`;
		if (args[0] === "display-message") return "dev\n";
		throw new Error("unexpected");
	};
	createTmuxReader({ run, env })(pi);
	const emit = async (name: string, event: any) => {
		let result;
		for (const h of handlers.get(name) ?? []) result = (await h(event, ctx)) ?? result;
		return result;
	};
	const command = (args: string) => commands.get(COMMAND).handler(args, ctx);
	return { emit, command, sent, notes, widgets, tmuxCalls, tools, commands };
}

test("command only preloads; nothing reaches the model until the next prompt", async () => {
	const h = harness();
	await h.command("dev:server -n 50");
	assert.equal(h.sent.length, 0, "no message sent at command time");
	assert.match(h.notes.at(-1)!.msg, /dev:1 \(window, 2 panes, 2 lines\).*next prompt/);
	assert.match(h.widgets.at(-1)![0]!, /tmux-reader: dev:1/);

	const result = await h.emit("before_agent_start", { messageType: "user", prompt: "why did it crash?" });
	assert.equal(result.message.customType, CUSTOM_TYPE);
	assert.match(result.message.content, /content of %2/);
	assert.match(result.message.content, /content of %3/);
	assert.equal(result.message.details.totalPanes, 2);
	assert.equal(h.widgets.at(-1), undefined, "widget cleared");

	// consumed exactly once
	assert.equal(await h.emit("before_agent_start", { messageType: "user", prompt: "again" }), undefined);
});

test("multiple invocations accumulate; clear drops them", async () => {
	const h = harness();
	await h.command("dev:0");
	await h.command("ops:1");
	await h.command("status");
	assert.match(h.notes.at(-1)!.msg, /dev:0 .*ops:1/);
	await h.command("clear");
	assert.equal(await h.emit("before_agent_start", { messageType: "user", prompt: "x" }), undefined);
});

test("custom-message runs do not consume the snapshot", async () => {
	const h = harness();
	await h.command("dev:0");
	assert.equal(await h.emit("before_agent_start", { messageType: "custom", message: {} }), undefined);
	assert.ok(await h.emit("before_agent_start", { messageType: "user", prompt: "x" }));
});

test("prompt typed while streaming queues the snapshot with the same delivery", async () => {
	const h = harness();
	await h.command("dev:0");
	assert.deepEqual(await h.emit("input", { text: "hi", source: "interactive", streamingBehavior: "followUp" }), { action: "continue" });
	assert.equal(h.sent.length, 1);
	assert.equal(h.sent[0]!.options.deliverAs, "followUp");
	assert.equal(await h.emit("before_agent_start", { messageType: "user", prompt: "x" }), undefined);
});

test("idle input and extension input do not consume", async () => {
	const h = harness();
	await h.command("dev:0");
	await h.emit("input", { text: "hi", source: "interactive" });
	await h.emit("input", { text: "hi", source: "extension", streamingBehavior: "steer" });
	assert.equal(h.sent.length, 0);
});

test("errors are reported and nothing is queued", async () => {
	const h = harness();
	await h.command("nope:1");
	assert.equal(h.notes.at(-1)!.level, "error");
	assert.match(h.notes.at(-1)!.msg, /session "nope" not found/);
	await h.command("dev --bogus");
	assert.match(h.notes.at(-1)!.msg, /unknown option[\s\S]*Usage/);
	assert.equal(await h.emit("before_agent_start", { messageType: "user", prompt: "x" }), undefined);
});

test("pi's own pane is skipped when reading its session/window", async () => {
	const h = harness(inventory(), { TMUX: "x", TMUX_PANE: "%2" });
	await h.command(":server");
	const r = await h.emit("before_agent_start", { messageType: "user", prompt: "x" });
	assert.doesNotMatch(r.message.content, /content of %2/);
	assert.match(r.message.content, /content of %3/);
});

test("list and help do not preload anything", async () => {
	const h = harness();
	await h.command("list");
	assert.match(h.notes.at(-1)!.msg, /dev:1  "server"/);
	await h.command("");
	assert.match(h.notes.at(-1)!.msg, /Usage/);
	assert.equal(await h.emit("before_agent_start", { messageType: "user", prompt: "x" }), undefined);
});

test("only read-only tmux subcommands are ever invoked", async () => {
	const h = harness();
	await h.command("dev -n all");
	await h.command("list");
	for (const c of h.tmuxCalls) assert.ok(["list-panes", "capture-pane", "display-message"].includes(c[0]!), c.join(" "));
});

test("session shutdown drops pending snapshots", async () => {
	const h = harness();
	await h.command("dev:0");
	await h.emit("session_shutdown", { reason: "reload" });
	assert.equal(await h.emit("before_agent_start", { messageType: "user", prompt: "x" }), undefined);
});
