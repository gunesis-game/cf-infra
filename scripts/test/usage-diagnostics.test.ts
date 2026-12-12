import {test} from "node:test";
import assert from "node:assert/strict";
import {billingPeriods,diagnostics} from "../usage-diagnostics.ts";
const now=new Date("2026-12-12T09:00:00Z");
test("reports active subscription windows without assuming calendar month",()=>{
 const periods=billingPeriods([{rate_plan:{id:"workers"},current_period_start:"2026-11-20T00:00:00Z",current_period_end:"2026-12-20T00:00:00Z"},{current_period_start:"2026-10-01",current_period_end:"2026-11-01"}],now);
 assert.deepEqual(periods,[{plan:"workers",start:"2026-11-20T00:00:00.000Z",end:"2026-12-20T00:00:00.000Z"}]);
});
test("raw diagnostics never establish billable totals or admission",async()=>{
 const r=await diagnostics({async get<T>(){return [] as T;}},async(q)=>{
  const node=q.includes("workersInvocationsAdaptive")?"workersInvocationsAdaptive":q.includes("durableObjectsPeriodicGroups")?"durableObjectsPeriodicGroups":q.includes("kvStorageAdaptiveGroups")?"kvStorageAdaptiveGroups":"durableObjectsStorageGroups";
  return {data:{viewer:{accounts:[{[node]:[{quantiles:{cpuTimeP50:2,cpuTimeP99:5},sum:{cpuTime:10},max:{byteCount:100,keyCount:2,storedBytes:200}}]}]}}};
 },"a".repeat(32),now);
 assert.equal(r.admission,"blocked");assert.equal(r.confirmed.workerCpuMs,null);
 assert.equal((r.measurements.kvStorageRawMaximum as any).values.byteCount,100);
});
test("missing billing and analytics permissions remain unknown",async()=>{
 const r=await diagnostics({async get<T>(){throw Error("denied");}},async()=>({errors:[{}]}),"a".repeat(32),now);
 assert.equal(r.activeSubscriptionPeriods,null);
 assert.ok(Object.values(r.measurements).every((v:any)=>v.status==="unknown"));
});
