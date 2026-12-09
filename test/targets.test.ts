import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTarget, resolveTarget, TargetError } from "../src/targets.ts";
import { inventory } from "./fixtures.ts";

const panes = inventory();
const ids = (t: { panes: { paneId: string }[] }) => t.panes.map((p) => p.paneId);

test("parseTarget forms", () => {
	assert.deepEqual(parseTarget("dev"), { session: "dev", raw: "dev" });
	assert.deepEqual(parseTarget("dev:"), { session: "dev", raw: "dev:" });
	assert.deepEqual(parseTarget("dev:1.0"), { session: "dev", window: "1.0", splitWindowPane: true, raw: "dev:1.0" });
	assert.deepEqual(parseTarget(":server"), { session: undefined, window: "server", splitWindowPane: true, raw: ":server" });
	assert.deepEqual(parseTarget("%4"), { pane: "%4", raw: "%4" });
	assert.deepEqual(parseTarget("@2"), { window: "@2", raw: "@2" });
	assert.throws(() => parseTarget("  "), TargetError);
});

test("session target selects all panes in the session", () => {
	const t = resolveTarget(parseTarget("dev"), panes);
	assert.equal(t.scope, "session");
	assert.deepEqual(ids(t), ["%1", "%2", "%3", "%4", "%5"]);
	assert.deepEqual(ids(resolveTarget(parseTarget("$2"), panes)), ["%6", "%7"]);
});

test("window by index and by name", () => {
	const byIndex = resolveTarget(parseTarget("dev:1"), panes);
	const byName = resolveTarget(parseTarget("dev:server"), panes);
	assert.equal(byIndex.scope, "window");
	assert.equal(byIndex.label, "dev:1");
	assert.deepEqual(ids(byIndex), ["%2", "%3"]);
	assert.deepEqual(ids(byName), ids(byIndex));
});

test("numeric token prefers index, falls back to name", () => {
	assert.deepEqual(ids(resolveTarget(parseTarget("dev:3"), panes)), ["%5"]);
	// window named "7" has index 3; no index 7 exists
	assert.deepEqual(ids(resolveTarget(parseTarget("dev:7"), panes)), ["%5"]);
});

test("pane by index, by %id and window name containing a dot", () => {
	const t = resolveTarget(parseTarget("dev:server.1"), panes);
	assert.equal(t.scope, "pane");
	assert.equal(t.label, "dev:1.1");
	assert.deepEqual(ids(t), ["%3"]);
	assert.deepEqual(ids(resolveTarget(parseTarget("dev:1.%2"), panes)), ["%2"]);
	assert.deepEqual(ids(resolveTarget(parseTarget("%4"), panes)), ["%4"]);
	const dotted = resolveTarget(parseTarget("dev:v1.2"), panes);
	assert.equal(dotted.scope, "window");
	assert.deepEqual(ids(dotted), ["%4"]);
	assert.deepEqual(ids(resolveTarget(parseTarget("dev:v1.2.0"), panes)), ["%4"]);
});

test("explicit selector fields", () => {
	assert.deepEqual(ids(resolveTarget({ session: "dev", window: "server", pane: "0", raw: "" }, panes)), ["%2"]);
	assert.deepEqual(ids(resolveTarget({ window: "@5", raw: "" }, panes)), ["%6"]);
	assert.deepEqual(ids(resolveTarget({ session: "dev", pane: "%3", raw: "" }, panes)), ["%3"]);
	assert.throws(() => resolveTarget({ session: "ops", pane: "%3", raw: "-s ops -p %3" }, panes), /give a window/);
	assert.throws(() => resolveTarget({ session: "dev", pane: "1", raw: "-s dev -p 1" }, panes), /give a window/);
});

test("current session is used when the session is omitted", () => {
	assert.deepEqual(ids(resolveTarget(parseTarget(":1"), panes, "ops")), ["%6"]);
	assert.deepEqual(ids(resolveTarget(parseTarget(":server.1"), panes, "dev")), ["%3"]);
	assert.throws(() => resolveTarget(parseTarget(":1"), panes), /not running inside tmux/);
});

test("helpful errors", () => {
	assert.throws(() => resolveTarget(parseTarget("nope"), panes), /session "nope" not found \(available: dev, ops\)/);
	assert.throws(() => resolveTarget(parseTarget("dev:nope"), panes), /windows: 0:editor, 1:server, 2:v1.2, 3:7/);
	assert.throws(() => resolveTarget(parseTarget("dev:1.9"), panes), /pane "9" not found/);
	assert.throws(() => resolveTarget(parseTarget("dev:nope.1"), panes), /window "nope.1" not found/);
	assert.throws(() => resolveTarget(parseTarget("ops:logs"), panes), /ambiguous/);
	assert.throws(() => resolveTarget(parseTarget("%99"), panes), /not found/);
	assert.throws(() => resolveTarget(parseTarget("dev"), []), /no tmux server/);
});
