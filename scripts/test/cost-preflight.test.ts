import {test} from "node:test";
import assert from "node:assert/strict";
import {inspectCost} from "../cost-preflight.ts";
test("even empty inventory and enabled spend policies cannot authorize activation",async()=>{
 const report=await inspectCost({async get<T>(path:string){return (path==="billing/spend-policies"?[{product_id:"workers",enabled:true,action:"usage_block",threshold_cents:0,current_state:{status:"below_limit",balance_cents:0}}]:[]) as T;}});
 assert.equal(report.admission,"blocked");
 assert.equal(report.inventory.workers,0);
 assert.equal(report.unavailable.length,0);
});
test("missing permissions remain unknown rather than zero usage",async()=>{
 const report=await inspectCost({async get<T>(){throw Error("403");}});
 assert.equal(report.admission,"blocked");assert.equal(report.unavailable.length,5);assert.deepEqual(report.inventory,{});
});
