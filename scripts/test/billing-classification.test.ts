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
 const r=classifyBillingRecords([row,row,{...row,ConsumedUnit:null},{...row,ConsumedQuantity:null},{...row,ServiceName:"https://example.com/private"},{...row,ServiceName:"ghp_fake"}]);
 assert.equal(r.groups[0].status,"unknown");assert.equal(r.groups[0].consumedQuantity,null);assert.equal(r.unclassifiedRecords,4);
 assert.ok(!JSON.stringify(r).includes("fixture"));assert.ok(!JSON.stringify(r).includes("ghp_fake"));
});

test("billing rejection diagnostics count every failing field without exposing values",()=>{
 const r=classifyBillingRecords([{...row,ServiceName:"ghp_privatefixture",ConsumedUnit:"",PricingUnit:null,ZoneId:undefined,ChargePeriodStart:"2026-12-01T00:00:00+00:00",ConsumedQuantity:-1,PricingQuantity:"privatefixture"},null]);
 assert.equal(r.unclassifiedRecords,2);
 assert.deepEqual(r.rejectionCounts,{"ServiceName.unsafe":1,"ServiceName.unsafe.potential-credential":1,"PricingUnit.null":1,"ChargePeriodStart.unsupported-format":1,"ConsumedQuantity.out-of-range":1,"PricingQuantity.type":1,"record.type":1});
 assert.ok(!JSON.stringify(r).includes("privatefixture"));assert.equal(r.admission,"blocked");
});
test("billing diagnostics distinguish invalid dates, reversed intervals and duplicate groups",()=>{
 const r=classifyBillingRecords([row,row,{...row,BillingPeriodStart:"bad"},{...row,ChargePeriodEnd:row.ChargePeriodStart}]);
 assert.deepEqual(r.rejectionCounts,{"group.duplicate-interval":1,"BillingPeriodStart.invalid-date":1,"ChargePeriod.invalid-order":1});
 assert.equal(r.unclassifiedRecords,2);assert.equal(r.groups[0].consumedQuantity,null);
 assert.deepEqual(classifyBillingRecords([row]).rejectionCounts,{});
});

test("documented optional zone and implicit consumption unit are accepted without inventing units",()=>{
 const r=classifyBillingRecords([{...row,ZoneId:undefined,ConsumedUnit:"",PricingUnit:"Count",ConsumedQuantity:17,PricingQuantity:0},{...row,ZoneId:null,ConsumedUnit:"Count"}]);
 assert.equal(r.unclassifiedRecords,0);assert.equal(r.groups.length,2);
 assert.deepEqual(r.observations,{missingZoneId:1,implicitConsumedUnit:1});
 const implicit=r.groups.find(g=>g.unitMeaning==="implicit-unverified");
 assert.equal(implicit?.unit,"");assert.equal(implicit?.consumedQuantity,17);assert.equal(implicit?.pricingQuantity,0);
 assert.equal(r.quotaMapping,"unverified");assert.equal(r.confirmedHeadroom,null);assert.equal(r.admission,"blocked");
});
test("missing and null zone IDs share a conservative duplicate identity",()=>{
 const r=classifyBillingRecords([{...row,ZoneId:undefined},row]);
 assert.equal(r.unclassifiedRecords,0);assert.equal(r.groups[0].status,"unknown");
 assert.equal(r.groups[0].consumedQuantity,null);assert.equal(r.rejectionCounts["group.duplicate-interval"],1);
});
test("optional field handling does not permit missing units, empty pricing units or invalid zones",()=>{
 const r=classifyBillingRecords([{...row,ConsumedUnit:undefined},{...row,PricingUnit:""},{...row,ZoneId:42},{...row,ServiceName:"https://example.com/private"}]);
 assert.equal(r.unclassifiedRecords,4);assert.deepEqual(r.rejectionCounts,{"ConsumedUnit.missing":1,"PricingUnit.empty":1,"ZoneId.type":1,"ServiceName.unsafe":1,"ServiceName.unsafe.unsupported-punctuation":1,"ServiceName.character-category.ascii-separator":1});
});

test("service label subreasons are fixed, overlapping and private",()=>{
 const fixtures=[
  ["X".repeat(81),["excessive-length"]],
  ["Workers: privatefixture",["unsupported-punctuation"],["ascii-separator"]],
  [" Workers",["invalid-start"]],
  ["Workers\tprivatefixture",["control-character"]],
  ["Workers \u00e9",["non-ascii"],["unicode-letter"]],
  ["github_pat_privatefixture",["potential-credential"]],
  ["Workers "+"ab".repeat(12),["identifier-like"]],
  ["!ghp_privatefixture\n\u00e9",["invalid-start","unsupported-punctuation","control-character","non-ascii","potential-credential"],["ascii-separator","unicode-letter"]]
 ] as const;
 for(const [label,reasons,categories=[]] of fixtures){
  const r=classifyBillingRecords([{...row,ServiceName:label}]);
  assert.equal(r.unclassifiedRecords,1);assert.equal(r.groups.length,0);
  assert.deepEqual(r.rejectionCounts,Object.fromEntries([["ServiceName.unsafe",1],...reasons.map(reason=>["ServiceName.unsafe."+reason,1]),...categories.map(category=>["ServiceName.character-category."+category,1])]));
  assert.ok(!JSON.stringify(r).includes(label));assert.ok(!JSON.stringify(r).includes("privatefixture"));
  assert.equal(r.confirmedHeadroom,null);assert.equal(r.admission,"blocked");
 }
});
test("service label diagnostics preserve the original acceptance boundary",()=>{
 const original=(v:string)=>/^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,79}$/.test(v)&&!/gh[pousr]_|github_pat_|[a-f0-9]{24,}/i.test(v);
 const labels=["A","A".repeat(80),"A".repeat(81),"Workers (first 10M) / ms._-","A\n","A\r","A\r\n","ghp_fixture","a".repeat(24)];
 for(let i=0;i<256;i++){const c=String.fromCharCode(i);labels.push(c+"Workers","Workers"+c,"Workers"+c+"X");}
 for(const label of labels){
  const r=classifyBillingRecords([{...row,ServiceName:label}]);
  assert.equal(r.unclassifiedRecords,original(label)?0:1);
  if(original(label))assert.deepEqual(r.rejectionCounts,{});
 }
});

test("rejected service character categories count presence once per record without revealing characters",()=>{
 const fixtures=[
  [":;!","ascii-separator"],["[{}]","ascii-bracket"],["'\"","ascii-quote"],
  ["%+$","ascii-math-currency"],["@#&","ascii-special"],
  ["\u2013\u2014","unicode-punctuation"],["\u00a0\u2003","unicode-separator"],
  ["\u00e9\u03b1","unicode-letter"],["\u0301\u0302","unicode-mark"],
  ["\u00b2\u0661","unicode-number"],["\u20ac\u{1f600}","unicode-symbol"],
  ["\u200d\ud800","unicode-other"]
 ] as const;
 for(const [chars,category] of fixtures){
  const label="Workers privatefixture "+chars+chars;
  const r=classifyBillingRecords([{...row,ServiceName:label},{...row,ServiceName:label}]);
  assert.equal(r.unclassifiedRecords,2);assert.equal(r.groups.length,0);
  assert.deepEqual(Object.fromEntries(Object.entries(r.rejectionCounts).filter(([key])=>key.startsWith("ServiceName.character-category."))),{["ServiceName.character-category."+category]:2});
  assert.ok(!JSON.stringify(r).includes("privatefixture"));assert.ok(!JSON.stringify(r).includes(label));
  assert.equal(r.confirmedHeadroom,null);assert.equal(r.admission,"blocked");
 }
});
test("character diagnostics overlap across categories but do not count allowed characters",()=>{
 const r=classifyBillingRecords([{...row,ServiceName:"Workers (ms)/._- :\u2014\u00a0"}]);
 assert.deepEqual(r.rejectionCounts,{"ServiceName.unsafe":1,"ServiceName.unsafe.non-ascii":1,"ServiceName.unsafe.unsupported-punctuation":1,"ServiceName.character-category.ascii-separator":1,"ServiceName.character-category.unicode-punctuation":1,"ServiceName.character-category.unicode-separator":1});
 assert.deepEqual(classifyBillingRecords([row]).rejectionCounts,{});
});
