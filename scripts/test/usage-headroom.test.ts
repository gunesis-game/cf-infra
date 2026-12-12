import {test} from "node:test";
import assert from "node:assert/strict";
import {headroom,windows,measureUsage} from "../usage-headroom.ts";
test("headroom is advisory, missing data unknown and excess clamps to zero",()=>{
 assert.equal(headroom("kvWrite","daily",499.2).estimatedRemaining,0);
 assert.equal(headroom("kvWrite","daily",600).status,"estimated-at-or-above-ceiling");
 assert.equal(headroom("kvWrite","daily",null).status,"unknown");
 assert.equal(headroom("workers","monthly",100).confirmedRemaining,null);
});
test("UTC date windows do not assume billing period",()=>{
 const w=windows(new Date("2026-12-12T09:30:00Z"));
 assert.equal(w.daily.from,"2026-12-12T00:00:00.000Z");assert.equal(w.monthly.start,"2026-12-01");
});
test("account aggregates remain estimates and absent actions remain unknown",async()=>{
 const result=await measureUsage(async(q)=>{
  const key=q.includes("workersInvocationsAdaptive")?"workersInvocationsAdaptive":q.includes("kvOperationsAdaptiveGroups")?"kvOperationsAdaptiveGroups":"durableObjectsInvocationsAdaptiveGroups";
  return {data:{viewer:{accounts:[{[key]:key==="kvOperationsAdaptiveGroups"?[{sum:{requests:20},dimensions:{actionType:"read"}}]:[{sum:{requests:100}}]}]}}};
 },"a".repeat(32),new Date("2026-12-12T09:30:00Z"));
 const daily=result.report.daily as any;
 assert.equal(daily.metrics.kvRead.usage,20);assert.equal(daily.metrics.kvWrite.usage,null);
 assert.equal(result.admission,"blocked");
});
test("analytics errors never become zero usage",async()=>{
 const result=await measureUsage(async()=>({errors:[{message:"denied"}]}),"a".repeat(32));
 assert.equal((result.report.daily as any).metrics.workers.usage,null);
 assert.equal((result.report.monthly as any).unavailable.length,3);
});
