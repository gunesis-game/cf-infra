import {test} from "node:test";
import assert from "node:assert/strict";
import {classifyBillingRecords} from "../billing-classification.ts";
import {inspectBillableUsage} from "../billable-usage.ts";
const row={ServiceName:"Workers Standard Requests (first 10M are included)",ConsumedUnit:"",PricingUnit:"Count",BillingPeriodStart:"2026-11-30T00:00:00Z",ChargePeriodStart:"2026-12-01T00:00:00Z",ChargePeriodEnd:"2026-12-02T00:00:00Z",SubscriptionId:"private-subscription",ZoneId:"private-zone",ConsumedQuantity:17,PricingQuantity:0,BilledCost:0,ChargeCategory:"Usage"};
const now=new Date("2026-12-06T00:00:00Z");
const day=86400000;
test("temporal coverage measures internal gaps and boundary ages independently of input order",()=>{
 const later={...row,ChargePeriodStart:"2026-12-03T00:00:00Z",ChargePeriodEnd:"2026-12-04T00:00:00Z"};
 for(const rows of [[row,later],[later,row]]){
  const r=classifyBillingRecords(rows,now);
  assert.deepEqual(r.temporalCoverage,{status:"observed-only",asOf:now.toISOString(),observedDimensions:1,earliestChargeStart:"2026-12-01T00:00:00.000Z",latestChargeEnd:"2026-12-04T00:00:00.000Z",oldestDimensionLatestChargeEnd:"2026-12-04T00:00:00.000Z",internalGaps:1,dimensionsWithInternalGaps:1,dimensionsStartingAfterBillingStart:1,futureChargeEndRecords:0,latestBoundaryAgeMs:2*day,oldestDimensionBoundaryAgeMs:2*day,completeBillingCoverage:null,providerReportingDelayMs:null});
  assert.equal(r.groups[0].consumedQuantity,34);assert.equal(r.confirmedHeadroom,null);assert.equal(r.admission,"blocked");
  assert.ok(!JSON.stringify(r).includes("private-"));
 }
});
test("temporal coverage keeps dimensions separate and exposes oldest dimension boundary age",()=>{
 const later={...row,ZoneId:"other-zone",ChargePeriodStart:"2026-12-04T00:00:00Z",ChargePeriodEnd:"2026-12-05T00:00:00Z"};
 const r=classifyBillingRecords([row,later],now).temporalCoverage;
 assert.equal(r.observedDimensions,2);assert.equal(r.internalGaps,0);assert.equal(r.latestBoundaryAgeMs,day);assert.equal(r.oldestDimensionBoundaryAgeMs,4*day);
});
test("nested and duplicate intervals cannot create artificial coverage gaps",()=>{
 const long={...row,ChargePeriodEnd:"2026-12-05T00:00:00Z"};
 const nested={...row,ChargePeriodStart:"2026-12-02T00:00:00Z",ChargePeriodEnd:"2026-12-03T00:00:00Z"};
 const adjacent={...row,ChargePeriodStart:"2026-12-05T00:00:00Z",ChargePeriodEnd:now.toISOString()};
 const r=classifyBillingRecords([nested,long,long,adjacent],now);
 assert.equal(r.temporalCoverage.internalGaps,0);assert.equal(r.temporalCoverage.latestBoundaryAgeMs,0);
 assert.equal(r.groups[0].consumedQuantity,null);assert.equal(r.temporalCoverage.completeBillingCoverage,null);
});
test("future ends suppress freshness without claiming provider delay",()=>{
 const r=classifyBillingRecords([row,{...row,ZoneId:"other-zone",ChargePeriodEnd:"2026-12-07T00:00:00Z"}],now).temporalCoverage;
 assert.equal(r.futureChargeEndRecords,1);assert.equal(r.latestBoundaryAgeMs,null);assert.equal(r.oldestDimensionBoundaryAgeMs,null);assert.equal(r.providerReportingDelayMs,null);
});
test("missing observations or invalid reference remain unknown",()=>{
 for(const rows of [[],[{...row,ServiceName:"Workers: private"}]]){
  const r=classifyBillingRecords(rows,now).temporalCoverage;
  assert.equal(r.status,"unknown");assert.equal(r.observedDimensions,null);assert.equal(r.internalGaps,null);assert.equal(r.earliestChargeStart,null);assert.equal(r.latestBoundaryAgeMs,null);assert.equal(r.futureChargeEndRecords,null);
 }
 for(const clock of [undefined,new Date(NaN)]){
  const r=classifyBillingRecords([row],clock).temporalCoverage;
  assert.equal(r.asOf,null);assert.equal(r.futureChargeEndRecords,null);assert.equal(r.latestBoundaryAgeMs,null);
 }
});
test("billing inspection propagates the fixed preflight timestamp",async()=>{
 const r=await inspectBillableUsage({async get<T>(path:string){
  if(path==="billable-usage/info")return {covered:true,subscriptions:[{id:row.SubscriptionId,start_timestamp:row.BillingPeriodStart,billing_cycle_anchor_timestamp:row.BillingPeriodStart}]} as T;
  if(path==="billable-usage")return [row] as T;
  throw Error("unavailable");
 }},now);
 assert.equal(r.classification?.temporalCoverage.asOf,now.toISOString());assert.equal(r.classification?.temporalCoverage.latestBoundaryAgeMs,4*day);assert.equal(r.admission,"blocked");
});
