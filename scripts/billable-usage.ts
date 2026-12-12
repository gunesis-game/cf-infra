import {describeRestFailure} from "./rest-errors.ts";
import {classifyBillingRecords} from "./billing-classification.ts";
// Billing-source records are retrospective observations, not admission evidence.
type Reader={get<T>(path:string):Promise<T>};
const unknown={status:"unknown",covered:null,activeSubscriptions:null,recordCount:null,recordedPositiveCost:null,confirmedHeadroom:null,admission:"blocked"} as const;
// Catalog visibility is independent of quota semantics. Never emit catalog values.
export async function inspectBillableCatalog(api:Reader,serviceNames:readonly string[]){
 const base={status:"unknown",metricCount:null,uniqueNameMatchRecords:null,ambiguousNameMatchRecords:null,unmatchedRecords:null,window:"current-calendar-month-to-date",mapping:"unverified",confirmedHeadroom:null,admission:"blocked"} as const;
 let result:unknown;
 try{result=await api.get<unknown>("billable/usage/billable-metrics");}catch(error){return {...base,reason:"catalog-unavailable",failure:describeRestFailure(error)};}
 if(!Array.isArray(result))return {...base,reason:"invalid-catalog"};
 if(!result.length)return {...base,reason:"empty-catalog"};
 const ids=new Set<string>();
 const names=new Map<string,number>();
 const nonempty=(v:unknown):v is string=>typeof v==="string"&&v.length>0;
 const strings=(v:unknown)=>Array.isArray(v)&&v.every(nonempty);
 const entries=(v:unknown)=>Array.isArray(v)&&v.every(x=>x&&typeof x==="object"&&!Array.isArray(x)&&nonempty(x.Id)&&nonempty(x.Name));
 for(const metric of result){
  if(!metric||typeof metric!=="object"||Array.isArray(metric)||!nonempty(metric.Id)||!nonempty(metric.Name)||ids.has(metric.Id)||!entries(metric.ProductCategory)||!entries(metric.ProductFamily)||!strings(metric.DimensionKeys)||!strings(metric.TagKeys))return {...base,reason:"invalid-catalog"};
  ids.add(metric.Id);
  names.set(metric.Name,(names.get(metric.Name)??0)+1);
 }
 let unique=0,ambiguous=0,unmatched=0;
 for(const label of serviceNames){
  const matches=names.get(label)??0;
  if(matches===1)unique++;
  else if(matches>1)ambiguous++;
  else unmatched++;
 }
 return {...base,status:"diagnostic-only",metricCount:ids.size,uniqueNameMatchRecords:unique,ambiguousNameMatchRecords:ambiguous,unmatchedRecords:unmatched,reason:"name-comparison-only"} as const;
}
export async function inspectBillableUsage(api:Reader,asOf?:Date){
  let info:unknown;
  try{info=await api.get<unknown>("billable-usage/info");}catch(error){return {...unknown,reason:"coverage-unavailable",failure:describeRestFailure(error)};}
  if(!info||typeof info!=="object"||!("covered" in info)||typeof info.covered!=="boolean"||!("subscriptions" in info)||!Array.isArray(info.subscriptions))return {...unknown,reason:"invalid-coverage"};
  if(!info.covered)return {...unknown,covered:false,reason:"account-not-covered"};
  const ids=new Set<string>();
  for(const s of info.subscriptions){
    if(!s||typeof s.id!=="string"||!s.id||ids.has(s.id)||typeof s.start_timestamp!=="string"||!Number.isFinite(Date.parse(s.start_timestamp))||typeof s.billing_cycle_anchor_timestamp!=="string"||!Number.isFinite(Date.parse(s.billing_cycle_anchor_timestamp))||(s.end_timestamp!==undefined&&(typeof s.end_timestamp!=="string"||!Number.isFinite(Date.parse(s.end_timestamp)))))return {...unknown,covered:true,reason:"invalid-subscription"};
    ids.add(s.id);
  }
  const active=info.subscriptions.filter(s=>s.end_timestamp===undefined);
  const base={...unknown,covered:true,activeSubscriptions:active.length};
  if(!active.length)return {...base,reason:"no-active-subscription"};
  let rows:unknown;
  // Documented V1 default is the current billing period, not calendar month.
  try{rows=await api.get<unknown>("billable-usage");}catch(error){return {...base,reason:"usage-unavailable",failure:describeRestFailure(error)};}
  if(!Array.isArray(rows)||!rows.length)return {...base,reason:"missing-records"};
  const activeIds=new Set(active.map(s=>s.id));
  for(const row of rows){
    if(!row||!activeIds.has(row.SubscriptionId)||row.ChargeCategory!=="Usage"||typeof row.BillingPeriodStart!=="string"||!Number.isFinite(Date.parse(row.BillingPeriodStart))||typeof row.ConsumedQuantity!=="number"||!Number.isFinite(row.ConsumedQuantity)||row.ConsumedQuantity<0||typeof row.BilledCost!=="number"||!Number.isFinite(row.BilledCost)||row.BilledCost<0||typeof row.ServiceName!=="string"||!row.ServiceName)return {...base,reason:"invalid-or-unattributed-record"};
  }
  // Never sum heterogeneous units, infer absent SKUs, or expose raw billing records.
  return {...base,status:"recorded-only",recordCount:rows.length,recordedPositiveCost:rows.some(r=>r.BilledCost>0),classification:classifyBillingRecords(rows,asOf),catalog:await inspectBillableCatalog(api,rows.map(r=>r.ServiceName)),reason:"retrospective-not-admission"};
}
