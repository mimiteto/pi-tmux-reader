import { test } from "node:test";
import assert from "node:assert/strict";
import { ArgsError, DEFAULT_LINES, parseArgs, parseLineCount, tokenize } from "../src/args.ts";

test("tokenize handles quotes and escapes", () => {
	assert.deepEqual(tokenize(`dev:"my window" -n 50`), ["dev:my window", "-n", "50"]);
	assert.deepEqual(tokenize(`'a b' c\\ d ""`), ["a b", "c d", ""]);
	assert.deepEqual(tokenize("   "), []);
	assert.throws(() => tokenize(`"oops`), ArgsError);
});

test("subcommands", () => {
	assert.deepEqual(parseArgs(""), { kind: "help" });
	assert.deepEqual(parseArgs("help"), { kind: "help" });
	assert.deepEqual(parseArgs("ls"), { kind: "list" });
	assert.deepEqual(parseArgs("list"), { kind: "list" });
	assert.deepEqual(parseArgs(" status "), { kind: "status" });
	assert.deepEqual(parseArgs("clear"), { kind: "clear" });
	assert.deepEqual(parseArgs("-h"), { kind: "help" });
	assert.deepEqual(parseArgs("dev --help"), { kind: "help" });
});

test("a session literally named like a subcommand is reachable with ':'", () => {
	const p = parseArgs("clear:");
	assert.equal(p.kind, "capture");
});

test("positional targets default to 1000 lines", () => {
	const p = parseArgs("dev dev:server.1");
	assert.equal(p.kind, "capture");
	if (p.kind !== "capture") return;
	assert.equal(p.lines, DEFAULT_LINES);
	assert.equal(p.selectors.length, 2);
	assert.equal(p.selectors[1]!.window, "server.1");
});

test("line count variants", () => {
	for (const input of ["dev -n 5000", "dev -n5000", "dev --lines 5000", "dev --lines=5000", "-n 5000 dev"]) {
		const p = parseArgs(input);
		assert.equal(p.kind === "capture" && p.lines, 5000, input);
	}
	const all = parseArgs("dev -n all");
	assert.equal(all.kind === "capture" && all.lines, "all");
	assert.throws(() => parseLineCount("0"), ArgsError);
	assert.throws(() => parseLineCount("-5"), ArgsError);
	assert.throws(() => parseLineCount("abc"), ArgsError);
	assert.throws(() => parseLineCount(""), ArgsError);
	assert.throws(() => parseLineCount("99999999999999999999"), ArgsError);
	assert.equal(parseLineCount("ALL"), "all");
	assert.throws(() => parseArgs("dev -n"), ArgsError);
});

test("explicit selector flags", () => {
	const p = parseArgs(`-s dev -w "v1.2" -p 0 -n 10`);
	assert.equal(p.kind, "capture");
	if (p.kind !== "capture") return;
	assert.deepEqual(p.selectors, [{ session: "dev", window: "v1.2", pane: "0", raw: "-s dev -w v1.2 -p 0" }]);
	assert.equal(p.lines, 10);
	assert.throws(() => parseArgs("-s dev -p 1"), /--pane needs --window/);
	const byId = parseArgs("-p %4");
	assert.equal(byId.kind === "capture" && byId.selectors[0]!.pane, "%4");
});

test("errors", () => {
	assert.throws(() => parseArgs("--write dev"), /unknown option/);
	assert.throws(() => parseArgs("-n 10"), /no tmux target/);
	assert.throws(() => parseArgs("-"), /unknown option "-"/);
});

test("-- ends options", () => {
	const p = parseArgs("-- -weird-session");
	assert.equal(p.kind === "capture" && p.selectors[0]!.session, "-weird-session");
});
