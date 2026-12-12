import {test} from "node:test";
import assert from "node:assert/strict";
import {classifyBillingRecords} from "../billing-classification.ts";
const row={ServiceName:"Workers Standard Requests (first 10M are included)",ConsumedUnit:"",PricingUnit:"Count",BillingPeriodStart:"2026-11-30T00:00:00Z",ChargePeriodStart:"2026-12-01T00:00:00Z",ChargePeriodEnd:"2026-12-02T00:00:00Z",SubscriptionId:"fixture",ConsumedQuantity:17,PricingQuantity:2,CumulatedPricingQuantity:999};
test("six observed exact billing tuples identify recorded dimensions without quota admission",()=>{
 const tuples=[
 [row.ServiceName,"","Count","workers-requests","requests"],
 ["Workers CPU ms (first 30M are included)","","Count","workers-cpu","milliseconds"],
 ["Durable Objects Compute Requests (First 1M is included)","","Count","durable-object-requests","requests"],
 ["Queues - Standard operations (First 1M included)","","Count","queues-operations","operations"],
 ["Observability Ingestion","Gigabytes","Gigabytes","observability-ingestion","gigabytes"],
 ["Observability Storage","GB-months","GB-months","observability-storage","gb-months"]
 ];
 const r=classifyBillingRecords(tuples.map(([ServiceName,ConsumedUnit,PricingUnit])=>({...row,ServiceName,ConsumedUnit,PricingUnit})));
 for(const [,,,metric,unit] of tuples){
  const m=r.metrics.observations.find(o=>o.metric===metric);
  assert.equal(m?.unit,unit);
  assert.equal(m?.recordedQuantity,metric==="observability-storage"?null:17);
 }
 assert.equal(r.metrics.quotaMapping,"unverified");assert.equal(r.metrics.confirmedHeadroom,null);assert.equal(r.metrics.admission,"blocked");
});
test("billing metric identification rejects near matches and never invents absent metrics",()=>{
 for(const change of [{ServiceName:row.ServiceName.toLowerCase()},{ServiceName:row.ServiceName+" "},{ConsumedUnit:"Count"},{PricingUnit:"Requests"}]){
  const r=classifyBillingRecords([{...row,...change}]);assert.equal(r.metrics.observations[0].status,"unmapped");assert.equal(r.metrics.observations[0].recordedQuantity,null);
 }
 assert.deepEqual(classifyBillingRecords([]).metrics.observations,[]);
 const r=classifyBillingRecords([{...row,ServiceName:"Workers: privatefixture"}]);
 assert.equal(r.metrics.unclassifiedRecords,1);assert.deepEqual(r.metrics.observations,[]);assert.ok(!JSON.stringify(r).includes("privatefixture"));
});
test("billing metric observations preserve periods and unknown duplicate totals",()=>{
 const r=classifyBillingRecords([row,row,{...row,BillingPeriodStart:"2026-10-30T00:00:00Z",ConsumedQuantity:0}]);
 assert.equal(r.metrics.observations.length,2);
 assert.equal(r.metrics.observations.find(o=>o.period.startsWith("2026-11"))?.recordedQuantity,null);
 assert.equal(r.metrics.observations.find(o=>o.period.startsWith("2026-10"))?.recordedQuantity,0);
 assert.equal(r.metrics.confirmedHeadroom,null);
});
