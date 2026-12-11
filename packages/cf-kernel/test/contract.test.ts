import { test } from "node:test";
import assert from "node:assert/strict";
import { assertPlugin, assertGrantList, assertRegistration } from "../src/contract.ts";
import type { Plugin } from "../src/contract.ts";

const plugin: Plugin = { name: "@gunesis-game/example", contract: 1, uses: ["logger"] };
const grants = { plugins: { [plugin.name]: { mount: "/example", grants: ["logger"] as const } } };
test("accepts v1 plugin and explicit grants", () => {
  assert.doesNotThrow(() => assertPlugin(plugin, plugin.name));
  assert.doesNotThrow(() => assertRegistration([plugin], grants));
});
test("rejects wrong name, version, capabilities and hooks", () => {
  for (const input of [null, {...plugin, contract: 2}, {...plugin, name: "../escape"},
    {...plugin, uses: ["db"]}, {...plugin, uses: ["logger", "logger"]},
    {...plugin, uses: Array(1)}, {...plugin, onRequest: true},
    {...plugin, schedule: "daily"}, {...plugin, onSchedule() {}},
    {...plugin, schedule: "weekly", onSchedule() {}}]) {
    assert.throws(() => assertPlugin(input), TypeError);
  }
  assert.throws(() => assertPlugin(plugin, "other"), TypeError);
});
test("accepts paired schedule and hook", () => {
  assert.doesNotThrow(() => assertPlugin({...plugin, schedule: "daily", onSchedule() {}}));
});
test("rejects malformed, duplicate and missing grants", () => {
  assert.throws(() => assertGrantList({plugins: {a:{mount:"/a/../b",grants:[]}}}));
  assert.throws(() => assertGrantList({plugins: {a:{mount:"/a",grants:[]},b:{mount:"/a",grants:[]}}}));
  assert.throws(() => assertRegistration([plugin], {plugins:{}}));
  assert.throws(() => assertRegistration([plugin], {plugins:{[plugin.name]:{mount:"/",grants:[]}}}));
  assert.throws(() => assertRegistration([plugin, plugin], grants));
  assert.throws(() => assertRegistration([], grants));
});
