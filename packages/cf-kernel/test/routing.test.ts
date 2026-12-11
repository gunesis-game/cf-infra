import { test } from "node:test";
import assert from "node:assert/strict";
import { createRouter } from "../src/routing.ts";
import { duePlugins } from "../src/scheduling.ts";
import type { Plugin } from "../src/contract.ts";
const car: Plugin = {name:"car", contract:1, uses:[]};
const detail: Plugin = {name:"detail", contract:1, uses:[]};
const router = createRouter([car, detail], {plugins:{car:{mount:"/car",grants:[]},detail:{mount:"/car/detail",grants:[]}}});
test("routes by longest matching path segment", () => {
  assert.equal(router.match("/car")?.plugin,car);
  assert.equal(router.match("/car/detail/1")?.plugin,detail);
  assert.equal(router.match("/carpet"),undefined);
  assert.equal(router.match("/car/details")?.plugin,car);
  assert.equal(router.match("/"),undefined);
});
test("root mount is a fallback", () => {
  const r = createRouter([car,detail],{plugins:{car:{mount:"/",grants:[]},detail:{mount:"/detail",grants:[]}}});
  assert.equal(r.match("/else")?.plugin,car);
  assert.equal(r.match("/detail")?.plugin,detail);
});
test("schedules use UTC and exclude unscheduled plugins", () => {
  const hourly: Plugin = {...car,schedule:"hourly",onSchedule(){}};
  const daily: Plugin = {...detail,schedule:"daily",onSchedule(){}};
  assert.deepEqual(duePlugins([hourly,daily,car],{scheduledTime:Date.UTC(2026,11,11,0)}),[hourly,daily]);
  assert.deepEqual(duePlugins([hourly,daily,car],{scheduledTime:Date.UTC(2026,11,11,1)}),[hourly]);
  assert.throws(()=>duePlugins([],{scheduledTime:NaN}));
});
