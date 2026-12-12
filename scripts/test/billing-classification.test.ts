import {test} from "node:test";
import assert from "node:assert/strict";
import {classifyBillingRecords} from "../billing-classification.ts";
const row={ServiceName:"Workers Standard",ConsumedUnit:"Count",PricingUnit:"Count",BillingPeriodStart:"2026-12-01T00:00:00Z",ChargePeriodStart:"2026-12-01T00:00:00Z",ChargePeriodEnd:"2026-12-02T00:00:00Z",SubscriptionId:"fixture",ZoneId:null,ConsumedQuantity:100,PricingQuantity:0,CumulatedPricingQuantity:999};
test("billing classification separates consumption and pricing and ignores cumulative pricing",()=>{
 const r=classifyBillingRecords([row,{...row,ChargePeriodStart:"2026-12-02T00:00:00Z",ChargePeriodEnd:"2026-12-03T00:00:00Z",ConsumedQuantity:50,PricingQuantity:2}]);
 assert.equal(r.groups[0].consumedQuantity,150);assert.equal(r.groups[0].pricingQuantity,2);assert.equal(r.confirmedHeadroom,null);assert.equal(r.admission,"blocked");
});
test("billing classification keeps units and periods separate and distinguishes explicit zero",()=>{
 const r=classifyBillingRecords([row,{...row,ConsumedUnit:"ms",ConsumedQuantity:0},{...row,BillingPeriodStart:"2026-11-01T00:00:00Z"}]);
 assert.equal(r.groups.length,3);assert.equal(r.groups.find(g=>g.unit==="ms")?.explicitZeroConsumption,true);
 assert.equal(classifyBillingRecords([]).groups.length,0);
});
test("billing classification refuses ambiguous duplicate records and invalid inputs",()=>{
 const r=classifyBillingRecords([row,row,{...row,ConsumedUnit:""},{...row,ConsumedQuantity:null},{...row,ServiceName:"https://example.com/private"},{...row,ServiceName:"ghp_fake"}]);
 assert.equal(r.groups[0].status,"unknown");assert.equal(r.groups[0].consumedQuantity,null);assert.equal(r.unclassifiedRecords,4);
 assert.ok(!JSON.stringify(r).includes("fixture"));assert.ok(!JSON.stringify(r).includes("ghp_fake"));
});

test("billing rejection diagnostics count every failing field without exposing values",()=>{
 const r=classifyBillingRecords([{...row,ServiceName:"ghp_privatefixture",ConsumedUnit:"",PricingUnit:null,ZoneId:undefined,ChargePeriodStart:"2026-12-01T00:00:00+00:00",ConsumedQuantity:-1,PricingQuantity:"privatefixture"},null]);
 assert.equal(r.unclassifiedRecords,2);
 assert.deepEqual(r.rejectionCounts,{"ServiceName.unsafe":1,"ConsumedUnit.empty":1,"PricingUnit.null":1,"ChargePeriodStart.unsupported-format":1,"ConsumedQuantity.out-of-range":1,"PricingQuantity.type":1,"ZoneId.missing":1,"record.type":1});
 assert.ok(!JSON.stringify(r).includes("privatefixture"));assert.equal(r.admission,"blocked");
});
test("billing diagnostics distinguish invalid dates, reversed intervals and duplicate groups",()=>{
 const r=classifyBillingRecords([row,row,{...row,BillingPeriodStart:"bad"},{...row,ChargePeriodEnd:row.ChargePeriodStart}]);
 assert.deepEqual(r.rejectionCounts,{"group.duplicate-interval":1,"BillingPeriodStart.invalid-date":1,"ChargePeriod.invalid-order":1});
 assert.equal(r.unclassifiedRecords,2);assert.equal(r.groups[0].consumedQuantity,null);
 assert.deepEqual(classifyBillingRecords([row]).rejectionCounts,{});
});
