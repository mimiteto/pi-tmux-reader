import { test } from "node:test";
import assert from "node:assert/strict";
import { completeArgs } from "../src/complete.ts";
import { tokenize } from "../src/args.ts";
import { inventory, pane } from "./fixtures.ts";

const panes = inventory();
const values = (t: string) => (completeArgs(t, panes) ?? []).map((i) => i.value);

test("empty input offers subcommands and sessions", () => {
	assert.deepEqual(values(""), ["list", "status", "clear", "help", "dev", "ops"]);
	assert.deepEqual(values("d"), ["dev"]);
});

test("windows by index and name, panes for split windows", () => {
	const v = values("dev:");
	assert.ok(v.includes("dev:1"));
	assert.ok(v.includes("dev:server"));
	assert.ok(v.includes("dev:1.0") && v.includes("dev:1.1"));
	assert.deepEqual(values("dev:s"), ["dev:server"]);
});

test("earlier tokens are kept in the value", () => {
	assert.deepEqual(values("ops:1 -n 50 dev:ser"), ["ops:1 -n 50 dev:server"]);
	assert.equal(completeArgs("dev ", panes)!.some((i) => i.value === "dev list"), false, "no subcommands after first token");
});

test("line counts after -n", () => {
	assert.deepEqual(values("dev -n "), ["dev -n 1000", "dev -n 5000", "dev -n 10000", "dev -n all"]);
	assert.deepEqual(values("dev --lines a"), ["dev --lines all"]);
});

test("flags", () => {
	assert.deepEqual(values("dev --l"), ["dev --lines"]);
});

test("window names with spaces are quoted and round-trip through the tokenizer", () => {
	const ps = [pane({ sessionName: "x", windowIndex: 0, windowName: "my window", paneIndex: 0 })];
	const v = (completeArgs("x:my", ps) ?? []).map((i) => i.value);
	assert.deepEqual(v, ['"x:my window"']);
	assert.deepEqual(tokenize(v[0]!), ["x:my window"]);
});

test("nothing to complete returns null", () => {
	assert.equal(completeArgs("zzz", panes), null);
});
