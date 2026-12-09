import { test } from "node:test";
import assert from "node:assert/strict";
import { assertReadOnly, guardRunner, parsePaneList, PANE_FORMAT, TmuxWriteRefusedError, currentSessionName } from "../src/tmux.ts";

test("assertReadOnly allows inspection commands", () => {
	assertReadOnly(["list-panes", "-a", "-F", PANE_FORMAT]);
	assertReadOnly(["capture-pane", "-p", "-J", "-t", "%1", "-S", "-1000"]);
	assertReadOnly(["capture-pane", "-p", "-J", "-t", "%1", "-S", "-"]);
	assertReadOnly(["display-message", "-p", "#{session_name}"]);
	assertReadOnly(["display-message", "-p", "-t", "%3", "#{session_name}"]);
});

test("assertReadOnly refuses anything that writes", () => {
	for (const args of [
		["send-keys", "-t", "%1", "rm -rf /", "Enter"],
		["kill-session", "-t", "dev"],
		["new-window"],
		["rename-window", "x"],
		["set-buffer", "x"],
		["paste-buffer"],
		["capture-pane", "-t", "%1"],
		["capture-pane", "-p", "-b", "buf", "-t", "%1"],
		["capture-pane", "-p", "-t"],
		["capture-pane", "-p", "-t", "%1", "extra"],
		["display-message", "hello"],
		["display-message", "-p", "-I", "x"],
		["display-message", "-p", "#(touch /tmp/pwned)"],
		["display-message", "-p", "a", "b"],
		["list-panes", "-a", "-F", "#(rm -rf ~)"],
		["list-panes", "-a", "-F", "x;", "kill-server"],
		["list-panes", ";", "send-keys", "x"],
		["list-panes", "\\;", "kill-server"],
		["list-sessions"],
		["toString"],
		[],
	]) {
		assert.throws(() => assertReadOnly(args), TmuxWriteRefusedError, args.join(" "));
	}
});

test("guardRunner blocks before the inner runner is called", async () => {
	let called = false;
	const run = guardRunner(async () => {
		called = true;
		return "";
	});
	await assert.rejects(run(["send-keys", "x"]), TmuxWriteRefusedError);
	assert.equal(called, false);
});

test("parsePaneList parses formatted rows", () => {
	const row = ["dev", "$1", "2", "my win", "@3", "1", "0", "%5", "1", "vim", "40", "120", "321"].join("\x1f");
	const [p] = parsePaneList(`${row}\n\n`);
	assert.deepEqual(p, {
		sessionName: "dev",
		sessionId: "$1",
		windowIndex: 2,
		windowName: "my win",
		windowId: "@3",
		windowActive: true,
		paneIndex: 0,
		paneId: "%5",
		paneActive: true,
		command: "vim",
		height: 40,
		width: 120,
		historySize: 321,
	});
});

test("currentSessionName only asks tmux when inside tmux", async () => {
	const calls: string[][] = [];
	const run = async (args: string[]) => {
		calls.push(args);
		return "dev\n";
	};
	assert.equal(await currentSessionName(run, {}), undefined);
	assert.equal(calls.length, 0);
	assert.equal(await currentSessionName(run, { TMUX: "/tmp/sock,1,0", TMUX_PANE: "%3" }), "dev");
	assert.deepEqual(calls[0], ["display-message", "-p", "-t", "%3", "#{session_name}"]);
});
