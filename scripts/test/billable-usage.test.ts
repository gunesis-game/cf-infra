import {RestFailure} from "../rest-errors.ts";
import {test} from "node:test";
import assert from "node:assert/strict";
import {inspectBillableUsage,inspectBillableCatalog} from "../billable-usage.ts";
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

const metric={Id:"private-metric",Name:"Workers: private-label",ProductCategory:[{Id:"private-category",Name:"private-category-name"}],ProductFamily:[{Id:"private-family",Name:"private-family-name"}],DimensionKeys:["private-dimension"],TagKeys:["private-tag"]};
test("catalog diagnostics compare exact names only and never disclose catalog values",async()=>{
 const calls:string[]=[];
 const r=await inspectBillableCatalog({async get<T>(path:string){calls.push(path);return [metric,{...metric,Id:"private-second",Name:"Other"},{...metric,Id:"private-third",Name:"Other"}] as T;}},[metric.Name,metric.Name,"Other","other",metric.Name+" "]);
 assert.deepEqual(calls,["billable/usage/billable-metrics"]);
 assert.deepEqual(r,{status:"diagnostic-only",metricCount:3,uniqueNameMatchRecords:2,ambiguousNameMatchRecords:1,unmatchedRecords:2,window:"current-calendar-month-to-date",mapping:"unverified",confirmedHeadroom:null,admission:"blocked",reason:"name-comparison-only"});
 assert.ok(!JSON.stringify(r).includes("private"));
});
test("catalog errors, empty responses and malformed or duplicate IDs remain unknown",async()=>{
 for(const data of [null,[],[metric,metric],[{...metric,Name:""}],[{...metric,TagKeys:null}],[{...metric,ProductFamily:[{}]}]]){
  const r=await inspectBillableCatalog({async get<T>(){return data as T;}},[metric.Name]);
  assert.equal(r.status,"unknown");assert.equal(r.metricCount,null);assert.equal(r.uniqueNameMatchRecords,null);assert.equal(r.unmatchedRecords,null);assert.equal(r.admission,"blocked");
  assert.equal(r.reason,Array.isArray(data)&&data.length===0?"empty-catalog":"invalid-catalog");
 }
 const r=await inspectBillableCatalog({async get<T>(){throw Error("private provider error");}},[]);
 assert.equal(r.reason,"catalog-unavailable");assert.ok(!JSON.stringify(r).includes("private"));
});
test("catalog evidence cannot widen V1 label acceptance and catalog failure preserves V1 observations",async()=>{
 const unsafe={...row,ServiceName:metric.Name};
 for(const available of [true,false]){
  const report=await inspectBillableUsage({async get<T>(path:string){
   if(path==="billable-usage/info")return info as T;
   if(path==="billable-usage")return [unsafe] as T;
   assert.equal(path,"billable/usage/billable-metrics");
   if(!available)throw Error("private failure");
   return [metric] as T;
  }});
  assert.equal(report.status,"recorded-only");
  assert.equal(report.classification?.unclassifiedRecords,1);
  assert.equal(report.classification?.groups.length,0);
  assert.equal(report.catalog?.uniqueNameMatchRecords,available?1:null);
  assert.equal(report.confirmedHeadroom,null);assert.equal(report.admission,"blocked");
  assert.ok(!JSON.stringify(report).includes("private"));
 }
});

test("billing catalog reports only sanitized REST failure classifications",async()=>{
 for(const reason of ["authorization-failure","endpoint-unavailable","rate-limited","timeout","invalid-response","incomplete-response","private-provider-error"]){
  const r=await inspectBillableUsage({async get<T>(path:string){
   if(path==="billable-usage/info")return info as T;
   if(path==="billable-usage")return [row] as T;
   throw new RestFailure(reason);
  }});
  assert.equal(r.status,"recorded-only");assert.equal(r.recordCount,1);
  assert.equal(r.catalog?.reason,"catalog-unavailable");
  assert.equal(r.catalog?.failure,reason==="private-provider-error"?"transport-failure":reason);
  assert.equal(r.catalog?.metricCount,null);assert.equal(r.admission,"blocked");
  assert.ok(!JSON.stringify(r).includes("private-provider-error"));
 }
});
