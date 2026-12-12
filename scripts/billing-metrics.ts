// Exact V1 display-label tuples observed in read-only run 48967554277.
// Pricing docs establish dimensions, not stable SKU identity or complete quota coverage.
const definitions=[
 ["Workers Standard Requests (first 10M are included)","","Count","workers-requests","requests","label-implied"],
 ["Workers CPU ms (first 30M are included)","","Count","workers-cpu","milliseconds","label-implied"],
 ["Durable Objects Compute Requests (First 1M is included)","","Count","durable-object-requests","requests","label-implied"],
 ["Queues - Standard operations (First 1M included)","","Count","queues-operations","operations","label-implied"],
 ["Observability Ingestion","Gigabytes","Gigabytes","observability-ingestion","gigabytes","explicit"],
 ["Observability Storage","GB-months","GB-months","observability-storage","gb-months","explicit"]
] as const;
type Group={service:string;unit:string;pricingUnit:string;period:string;records:number;status:string;consumedQuantity:number|null};
export function identifyRecordedMetrics(groups:readonly Group[],unclassifiedRecords:number){
 const observations=groups.map(g=>{
  const match=definitions.find(d=>d[0]===g.service&&d[1]===g.unit&&d[2]===g.pricingUnit);
  if(!match)return {status:"unmapped",metric:null,unit:null,period:g.period,records:g.records,recordedQuantity:null} as const;
  // Storage interval aggregation is not established. Never promote a group sum.
  const usable=g.status==="recorded-only"&&g.consumedQuantity!==null&&Number.isFinite(g.consumedQuantity)&&g.consumedQuantity>=0&&match[3]!=="observability-storage";
  return {status:usable?"recorded-only":"quantity-unknown",metric:match[3],unit:match[4],unitEvidence:match[5],period:g.period,records:g.records,recordedQuantity:usable?g.consumedQuantity:null} as const;
 });
 return {status:"diagnostic-only",observations,unclassifiedRecords,quotaMapping:"unverified",confirmedHeadroom:null,admission:"blocked"} as const;
}
