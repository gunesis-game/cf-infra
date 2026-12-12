import {classifyBillingRecords} from "./billing-classification.ts";
// Billing-source records are retrospective observations, not admission evidence.
type Reader={get<T>(path:string):Promise<T>};
const unknown={status:"unknown",covered:null,activeSubscriptions:null,recordCount:null,recordedPositiveCost:null,confirmedHeadroom:null,admission:"blocked"} as const;
export async function inspectBillableUsage(api:Reader){
  let info:unknown;
  try{info=await api.get<unknown>("billable-usage/info");}catch{return {...unknown,reason:"coverage-unavailable"};}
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
  try{rows=await api.get<unknown>("billable-usage");}catch{return {...base,reason:"usage-unavailable"};}
  if(!Array.isArray(rows)||!rows.length)return {...base,reason:"missing-records"};
  const activeIds=new Set(active.map(s=>s.id));
  for(const row of rows){
    if(!row||!activeIds.has(row.SubscriptionId)||row.ChargeCategory!=="Usage"||typeof row.BillingPeriodStart!=="string"||!Number.isFinite(Date.parse(row.BillingPeriodStart))||typeof row.ConsumedQuantity!=="number"||!Number.isFinite(row.ConsumedQuantity)||row.ConsumedQuantity<0||typeof row.BilledCost!=="number"||!Number.isFinite(row.BilledCost)||row.BilledCost<0||typeof row.ServiceName!=="string"||!row.ServiceName)return {...base,reason:"invalid-or-unattributed-record"};
  }
  // Never sum heterogeneous units, infer absent SKUs, or expose raw billing records.
  return {...base,status:"recorded-only",recordCount:rows.length,recordedPositiveCost:rows.some(r=>r.BilledCost>0),classification:classifyBillingRecords(rows),reason:"retrospective-not-admission"};
}
