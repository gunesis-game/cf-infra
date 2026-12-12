import {test} from "node:test";
import assert from "node:assert/strict";
import {inspectBillableUsage} from "../billable-usage.ts";
const info={covered:true,subscriptions:[{id:"fixture",start_timestamp:"2026-01-01T00:00:00Z",billing_cycle_anchor_timestamp:"2026-01-01T00:00:00Z"}]};
const row={SubscriptionId:"fixture",ChargeCategory:"Usage",BillingPeriodStart:"2026-12-01T00:00:00Z",ConsumedQuantity:100,BilledCost:0,ServiceName:"Workers Standard"};
const reader=(coverage:unknown,rows:unknown)=>({async get<T>(path:string){return (path==="billable-usage/info"?coverage:rows) as T;}});
test("billing observations never establish confirmed headroom or admission",async()=>{
 const report=await inspectBillableUsage(reader(info,[row]));
 assert.equal(report.status,"recorded-only");assert.equal(report.recordCount,1);
 assert.equal(report.recordedPositiveCost,false);assert.equal(report.confirmedHeadroom,null);assert.equal(report.admission,"blocked");
 assert.equal((await inspectBillableUsage(reader(info,[{...row,BilledCost:1}]))).recordedPositiveCost,true);
});
test("missing, malformed and unattributed billable usage remain unknown",async()=>{
 for(const rows of [[],null,[{...row,SubscriptionId:"other"}],[{...row,ConsumedQuantity:null}],[{...row,BilledCost:null}]]){
  const r=await inspectBillableUsage(reader(info,rows));assert.equal(r.status,"unknown");assert.equal(r.recordedPositiveCost,null);assert.equal(r.admission,"blocked");
 }
 const r=await inspectBillableUsage({async get<T>(){throw Error("private provider message");}});
 assert.equal(r.reason,"coverage-unavailable");assert.equal(r.confirmedHeadroom,null);
});
test("uncovered or malformed subscription coverage does not query usage",async()=>{
 for(const coverage of [{covered:false,subscriptions:[]},{covered:true,subscriptions:[]},{covered:true,subscriptions:[{}]}]){
  let calls=0;
  const r=await inspectBillableUsage({async get<T>(){calls++;return coverage as T;}});
  assert.equal(calls,1);assert.equal(r.status,"unknown");assert.equal(r.admission,"blocked");
 }
});
