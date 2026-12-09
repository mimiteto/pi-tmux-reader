import { test } from "node:test";
import assert from "node:assert/strict";
import { completeArgs } from "../src/complete.ts";
import { splitForCompletion, tokenize } from "../src/args.ts";
import { parseTarget, resolveTarget } from "../src/targets.ts";
import { inventory, pane } from "./fixtures.ts";

const panes = inventory();
const values = (t: string, ps = panes) => (completeArgs(t, ps) ?? []).map((i) => i.value);

test("sessions with more than one pane complete to 'session:'", () => {
	assert.deepEqual(values(""), ["list", "status", "clear", "help", "dev:", "ops:"]);
	assert.deepEqual(values("o"), ["ops:", "ops:1", "ops:2"], "a single match also lists its windows");
	assert.deepEqual(values("dev").slice(0, 3), ["dev:", "dev:0", "dev:editor"]);
});

test("a session with a single pane completes to its bare name", () => {
	const ps = [pane({ sessionName: "staging", windowIndex: 1, paneIndex: 1 })];
	assert.deepEqual(values("stag", ps), ["staging"]);
});

test("a single window that is split still gets ':' so a pane can be picked", () => {
	const ps = [
		pane({ sessionName: "solo", windowIndex: 1, windowName: "w", paneIndex: 1 }),
		pane({ sessionName: "solo", windowIndex: 1, windowName: "w", paneIndex: 2 }),
	];
	assert.deepEqual(values("so", ps), ["solo:", "solo:1.", "solo:w."]);
	assert.deepEqual(values("solo:", ps), ["solo:1.", "solo:w."]);
	assert.deepEqual(values("solo:1.", ps), ["solo:1.1", "solo:1.2"]);
});

test("windows by index and name; split windows complete to 'window.'", () => {
	assert.deepEqual(values("dev:"), ["dev:0", "dev:editor", "dev:1.", "dev:server.", "dev:2", "dev:v1.2", "dev:3", "dev:7"]);
	assert.deepEqual(values("dev:s"), ["dev:server.", "dev:server.0", "dev:server.1"], "a single split window also lists its panes");
	assert.deepEqual(values("dev:1"), ["dev:1.", "dev:1.0", "dev:1.1"]);
	assert.deepEqual(values("dev:e"), ["dev:editor"], "nothing below a single-pane window");
});

test("window names that would resolve elsewhere are not offered", () => {
	// both ops windows are named "logs": only indexes
	assert.deepEqual(values("ops:"), ["ops:1", "ops:2"]);
	const ps = [
		pane({ sessionName: "n", windowIndex: 1, windowName: "2", paneIndex: 0 }),
		pane({ sessionName: "n", windowIndex: 2, windowName: "x", paneIndex: 0 }),
		pane({ sessionName: "n", windowIndex: 3, windowName: "3", paneIndex: 0 }),
	];
	assert.deepEqual(values("n:", ps), ["n:1", "n:2", "n:x", "n:3"]);
});

test("after 'window.' the pane numbers are suggested", () => {
	assert.deepEqual(values("dev:1."), ["dev:1.0", "dev:1.1"]);
	assert.deepEqual(values("dev:server."), ["dev:server.0", "dev:server.1"]);
	assert.deepEqual(values("dev:1.1"), ["dev:1.1"]);
	assert.equal(completeArgs("dev:1.0", panes)![0]!.description, "pane %2, zsh");
});

test("every suggestion is a valid target that reads the expected panes", () => {
	const ids = (t: string) => resolveTarget(parseTarget(t), panes).panes.map((p) => p.paneId);
	assert.deepEqual(ids("dev:"), ["%1", "%2", "%3", "%4", "%5"]);
	assert.deepEqual(ids("dev:1."), ["%2", "%3"]);
	assert.deepEqual(ids("dev:server."), ["%2", "%3"]);
	for (const prefix of ["", "dev:", "ops:", "dev:1.", "dev:server."]) {
		for (const v of values(prefix)) if (v.includes(":")) assert.doesNotThrow(() => resolveTarget(parseTarget(v), panes), v);
	}
});

test("earlier tokens are kept in the value", () => {
	assert.deepEqual(values("ops:1 -n 50 dev:ser")[0], "ops:1 -n 50 dev:server.");
	assert.equal(completeArgs("dev ", panes)!.some((i) => i.value === "dev list"), false, "no subcommands after first token");
});

test("line counts after -n", () => {
	assert.deepEqual(values("dev -n "), ["dev -n 1000", "dev -n 5000", "dev -n 10000", "dev -n all"]);
	assert.deepEqual(values("dev --lines a"), ["dev --lines all"]);
});

test("flags", () => {
	assert.deepEqual(values("dev --l"), ["dev --lines"]);
});

test("names with spaces are quoted, and completion continues inside quotes", () => {
	const ps = [
		pane({ sessionName: "x", windowIndex: 0, windowName: "my window", paneIndex: 0 }),
		pane({ sessionName: "x", windowIndex: 0, windowName: "my window", paneIndex: 1 }),
	];
	assert.deepEqual(values("x:my", ps)[0], '"x:my window."');
	assert.deepEqual(values('"x:my wi', ps)[0], '"x:my window."', "open quote");
	assert.deepEqual(values('-n 5 "x:my window."', ps), ['-n 5 "x:my window.0"', '-n 5 "x:my window.1"']);
	assert.deepEqual(tokenize('"x:my window.1"'), ["x:my window.1"]);
});

test("splitForCompletion", () => {
	assert.deepEqual(splitForCompletion(""), { head: "", token: "", previous: [] });
	assert.deepEqual(splitForCompletion("a -n "), { head: "a -n ", token: "", previous: ["a", "-n"] });
	assert.deepEqual(splitForCompletion('a "b c'), { head: "a ", token: "b c", previous: ["a"] });
	assert.deepEqual(splitForCompletion("a b\\ c"), { head: "a ", token: "b c", previous: ["a"] });
});

test("nothing to complete returns null", () => {
	assert.equal(completeArgs("zzz", panes), null);
	assert.equal(completeArgs("dev:v1.2", panes), null, "a single-pane window typed in full");
});

test("drill-down through pi's own autocomplete provider", async () => {
	const { CombinedAutocompleteProvider } = await import("@earendil-works/pi-tui");
	const provider = new CombinedAutocompleteProvider(
		[{ name: "tmux-reader", getArgumentCompletions: (prefix: string) => completeArgs(prefix, panes) }],
		process.cwd(),
	);
	const options = { force: false, signal: new AbortController().signal };
	let line = "/tmux-reader de";
	const pick = async (label: string) => {
		const s = (await provider.getSuggestions([line], 0, line.length, options))!;
		const item = s.items.find((i) => i.label === label)!;
		assert.ok(item, `${label} offered for ${line}`);
		line = provider.applyCompletion([line], 0, line.length, item, s.prefix).lines[0]!;
	};
	await pick("dev:");
	assert.equal(line, "/tmux-reader dev:");
	await pick("dev:server.");
	assert.equal(line, "/tmux-reader dev:server.");
	await pick("dev:server.1");
	assert.equal(line, "/tmux-reader dev:server.1");
});
