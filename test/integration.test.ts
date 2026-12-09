/**
 * Runs against a real tmux server on a private socket directory (TMUX_TMPDIR),
 * so the user's own sessions are never touched. Skipped when tmux is missing.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureTargets } from "../src/capture.ts";
import { parseTarget } from "../src/targets.ts";
import { createTmuxRunner, listAllPanes } from "../src/tmux.ts";

let hasTmux = true;
try {
	execFileSync("tmux", ["-V"]);
} catch {
	hasTmux = false;
}

const dir = mkdtempSync(join(tmpdir(), "tmux-reader-it-"));
const env = { ...process.env, TMUX_TMPDIR: dir, TMUX: undefined, TMUX_PANE: undefined };
const tmux = (...args: string[]) => execFileSync("tmux", args, { env, encoding: "utf8" });

// The runner under test spawns tmux with process.env, so point that at the private server too.
const saved = { TMUX_TMPDIR: process.env.TMUX_TMPDIR, TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE };
function restoreEnv() {
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

/** Wait until the pane's last line is `lastLine`, so the test does not race the shell. */
function waitFor(target: string, lastLine: string) {
	for (let i = 0; i < 100; i++) {
		if (tmux("capture-pane", "-p", "-t", target).trimEnd().endsWith(lastLine)) return;
		execFileSync("sleep", ["0.05"]);
	}
	throw new Error(`timed out waiting for "${lastLine}" in ${target}`);
}

before(() => {
	if (!hasTmux) return;
	process.env.TMUX_TMPDIR = dir;
	delete process.env.TMUX;
	delete process.env.TMUX_PANE;
	// history-limit only applies to panes created after it is set.
	tmux("-f", "/dev/null", "start-server", ";", "set-option", "-g", "history-limit", "50000", ";",
		"new-session", "-d", "-s", "it", "-n", "first", "-x", "80", "-y", "20");
	tmux("new-window", "-t", "it:", "-n", "build log");
	tmux("split-window", "-t", "it:build log");
	// Print numbered lines in each pane, then wait.
	tmux("send-keys", "-t", "it:first.0", "seq 1 3000; sleep 600", "Enter");
	tmux("send-keys", "-t", "it:build log.0", "seq 1 10 | sed 's/^/top-/'; sleep 600", "Enter");
	tmux("send-keys", "-t", "it:build log.1", "seq 1 10 | sed 's/^/bottom-/'; sleep 600", "Enter");
	waitFor("it:first.0", "3000");
	waitFor("it:build log.0", "top-10");
	waitFor("it:build log.1", "bottom-10");
});

after(() => {
	if (hasTmux) {
		try {
			tmux("kill-server");
		} catch {}
	}
	restoreEnv();
	rmSync(dir, { recursive: true, force: true });
});

test("real tmux: default 1000 lines, more on request, windows by name and index", { skip: !hasTmux }, async () => {
	const run = createTmuxRunner();
	const panes = await listAllPanes(run);
	assert.deepEqual(
		panes.map((p) => `${p.sessionName}:${p.windowIndex}.${p.paneIndex} ${p.windowName}`),
		["it:0.0 first", "it:1.0 build log", "it:1.1 build log"],
	);

	const [def] = await captureTargets(run, [parseTarget("it:first")], 1000);
	const lines = def!.panes[0]!.text.split("\n");
	assert.equal(lines.length, 1000);
	assert.equal(lines.at(-1), "3000");
	assert.equal(lines[0], "2001");

	const [more] = await captureTargets(run, [parseTarget("it:0.0")], 2500);
	assert.equal(more!.panes[0]!.lineCount, 2500);

	const [all] = await captureTargets(run, [parseTarget("it:0")], "all");
	assert.ok(all!.panes[0]!.text.split("\n").includes("1"), "full history includes the first line");

	const [win] = await captureTargets(run, [parseTarget("it:build log")], 1000);
	assert.equal(win!.panes.length, 2);
	assert.match(win!.panes[0]!.text, /top-10/);
	assert.match(win!.panes[1]!.text, /bottom-10/);

	const [pane] = await captureTargets(run, [{ session: "it", window: "1", pane: "1", raw: "" }], 1000);
	assert.equal(pane!.scope, "pane");
	assert.match(pane!.panes[0]!.text, /bottom-10/);

	const [session] = await captureTargets(run, [parseTarget("it")], 5);
	assert.equal(session!.panes.length, 3);
});

test("real tmux: writing commands are refused before reaching tmux", { skip: !hasTmux }, async () => {
	const run = createTmuxRunner();
	await assert.rejects(run(["send-keys", "-t", "it:0", "echo pwned", "Enter"]), /read-only/);
	await assert.rejects(run(["kill-server"]), /read-only/);
	assert.match(tmux("list-sessions"), /^it:/);
});
