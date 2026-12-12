import {test} from "node:test";
import assert from "node:assert/strict";
import {classifyBillingRecords} from "../billing-classification.ts";
const row={ServiceName:"Workers Standard Requests (first 10M are included)",ConsumedUnit:"",PricingUnit:"Count",BillingPeriodStart:"2026-11-30T00:00:00Z",ChargePeriodStart:"2026-12-01T00:00:00Z",ChargePeriodEnd:"2026-12-02T00:00:00Z",SubscriptionId:"private-subscription",ZoneId:"private-zone",ConsumedQuantity:17,PricingQuantity:2};
const interval=(start:string,end:string)=>({...row,ChargePeriodStart:start,ChargePeriodEnd:end});
test("adjacent charge intervals retain recorded quantities independent of input order",()=>{
 const next=interval("2026-12-02T00:00:00.000Z","2026-12-03T00:00:00Z");
 for(const rows of [[row,next],[next,row]]){
  const r=classifyBillingRecords(rows);
  assert.deepEqual(r.chargePeriodIntegrity,{adjacentIntervals:1,overlappingIntervals:0,beforeBillingPeriodRecords:0});
  assert.equal(r.groups[0].consumedQuantity,34);assert.equal(r.groups[0].pricingQuantity,4);
  assert.equal(r.metrics.observations[0].recordedQuantity,34);
  assert.deepEqual(r.rejectionCounts,{});
 }
});
test("nested and partially overlapping distinct charge intervals invalidate entire group",()=>{
 const long=interval("2026-12-01T00:00:00Z","2026-12-05T00:00:00Z");
 const nested=interval("2026-12-02T00:00:00Z","2026-12-03T00:00:00Z");
 const partial=interval("2026-12-04T00:00:00Z","2026-12-06T00:00:00Z");
 for(const rows of [[long,nested,partial],[partial,nested,long]]){
  const r=classifyBillingRecords(rows.map(x=>({...x,ConsumedQuantity:0})));
  assert.equal(r.chargePeriodIntegrity.overlappingIntervals,2);
  assert.equal(r.rejectionCounts["group.overlapping-interval"],2);
  assert.equal(r.groups[0].status,"unknown");assert.equal(r.groups[0].consumedQuantity,null);
  assert.equal(r.groups[0].pricingQuantity,null);assert.equal(r.groups[0].explicitZeroConsumption,false);
  assert.equal(r.metrics.observations[0].recordedQuantity,null);
  assert.equal(r.confirmedHeadroom,null);assert.equal(r.admission,"blocked");
  assert.ok(!JSON.stringify(r).includes("private-"));
 }
});
test("duplicate intervals retain separate diagnostics and missing/null zones share overlap identity",()=>{
 const r=classifyBillingRecords([{...row,ZoneId:undefined},{...row,ZoneId:null},{...row,ZoneId:null,ChargePeriodEnd:"2026-12-03T00:00:00Z"}]);
 assert.equal(r.rejectionCounts["group.duplicate-interval"],1);
 assert.equal(r.rejectionCounts["group.overlapping-interval"],1);
 assert.equal(r.chargePeriodIntegrity.overlappingIntervals,1);
 assert.equal(r.groups[0].consumedQuantity,null);
});
test("charge interval comparisons remain scoped to equivalent metric period and resource dimensions",()=>{
 const r=classifyBillingRecords([row,{...row,SubscriptionId:"other-subscription"},{...row,ZoneId:"other-zone"},{...row,BillingPeriodStart:"2026-10-30T00:00:00Z"},{...row,ServiceName:"Workers CPU ms (first 30M are included)"}]);
 assert.equal(r.chargePeriodIntegrity.overlappingIntervals,0);
 assert.equal(r.groups.length,3);
 assert.equal(r.groups.find(g=>g.service===row.ServiceName&&g.records===3)?.consumedQuantity,51);
 assert.ok(r.groups.every(g=>g.status==="recorded-only"));
});
test("charge intervals preceding billing start invalidate totals without fabricating an end",()=>{
 const before=interval("2026-11-29T23:59:59Z","2026-11-30T01:00:00Z");
 const at=interval("2026-11-30T00:00:00Z","2026-11-30T01:00:00Z");
 const r=classifyBillingRecords([before,row]);
 assert.equal(r.chargePeriodIntegrity.beforeBillingPeriodRecords,1);
 assert.equal(r.rejectionCounts["group.charge-before-billing-period"],1);
 assert.equal(r.unclassifiedRecords,0);assert.equal(r.groups[0].consumedQuantity,null);
 assert.equal(r.metrics.observations[0].recordedQuantity,null);
 const valid=classifyBillingRecords([at]);
 assert.equal(valid.chargePeriodIntegrity.beforeBillingPeriodRecords,0);
 assert.equal(valid.groups[0].consumedQuantity,17);
 assert.equal(valid.confirmedHeadroom,null);assert.equal(valid.admission,"blocked");
});
