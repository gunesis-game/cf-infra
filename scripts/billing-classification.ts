import {identifyRecordedMetrics} from "./billing-metrics.ts";
// V1 service labels are display names, not stable catalog identifiers.
// Report exact safe label/unit combinations; never infer a quota mapping.
type Group={service:string;unit:string;unitMeaning:"explicit"|"implicit-unverified";pricingUnit:string;period:string;records:number;consumedQuantity:number|null;pricingQuantity:number|null;explicitZeroConsumption:boolean;status:"recorded-only"|"unknown"};
const safeLabel=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,79}$/.test(v)&&!/gh[pousr]_|github_pat_|[a-f0-9]{24,}/i.test(v);
// Only diagnose rejected labels; safeLabel remains the acceptance authority.
const unsafeLabelReasons=(v:string):string[]=>{
 const reasons:string[]=[];
 if(v.length>80)reasons.push("excessive-length");
 if(!/^[A-Za-z0-9]/.test(v))reasons.push("invalid-start");
 if(/[\x00-\x1f\x7f]/.test(v))reasons.push("control-character");
 if(/[^\x00-\x7f]/.test(v))reasons.push("non-ascii");
 if(/[\x20-\x7e]/.test(v.replace(/[A-Za-z0-9 ._()/-]/g,"")))reasons.push("unsupported-punctuation");
 if(/gh[pousr]_|github_pat_/i.test(v))reasons.push("potential-credential");
 if(/[a-f0-9]{24,}/i.test(v))reasons.push("identifier-like");
 return reasons.length?reasons:["other"];
};
// Fixed category presence per rejected record, never character values or positions.
const characterCategories=(v:string):Set<string>=>{
 const categories=new Set<string>();
 for(const c of v){
  if(/^[A-Za-z0-9 ._()/-]$/.test(c))continue;
  if(/^[\x20-\x7e]$/.test(c)){
   if(/^[,:;!?]$/.test(c))categories.add("ascii-separator");
   else if(/^[\[\]{}<>]$/.test(c))categories.add("ascii-bracket");
   else if(/^['"\x60]$/.test(c))categories.add("ascii-quote");
   else if(/^[%$+=*^~]$/.test(c))categories.add("ascii-math-currency");
   else if(/^[\\|@#&]$/.test(c))categories.add("ascii-special");
   else categories.add("ascii-other");
  }else if(/[^\x00-\x7f]/.test(c)){
   if(/\p{P}/u.test(c))categories.add("unicode-punctuation");
   else if(/\p{Z}/u.test(c))categories.add("unicode-separator");
   else if(/\p{L}/u.test(c))categories.add("unicode-letter");
   else if(/\p{M}/u.test(c))categories.add("unicode-mark");
   else if(/\p{N}/u.test(c))categories.add("unicode-number");
   else if(/\p{S}/u.test(c))categories.add("unicode-symbol");
   else if(/\p{C}/u.test(c))categories.add("unicode-other");
   else categories.add("unicode-unclassified");
  }
 }
 return categories;
};
const quantity=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER;
const date=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
export function classifyBillingRecords(rows:unknown[],asOf?:Date){
 const clock=asOf?.getTime();
 const reference=clock!==undefined&&Number.isFinite(clock)?clock:null;
 let earliest:number|null=null,latest:number|null=null,oldestDimensionEnd:number|null=null;
 let gapCount=0,dimensionsWithGaps=0,dimensionsStartingLate=0,futureEndRecords=0;
 const groups=new Map<string,Group>();
 const seen=new Set<string>();
 const intervals=new Map<string,{group:Group;start:number;end:number}[]>();
 const chargePeriodIntegrity={adjacentIntervals:0,overlappingIntervals:0,beforeBillingPeriodRecords:0};
 let unclassifiedRecords=0;
 const rejectionCounts:Record<string,number>={};
 const observations={missingZoneId:0,implicitConsumedUnit:0};
 const count=(code:string)=>{rejectionCounts[code]=(rejectionCounts[code]??0)+1;};
 const labelReason=(v:unknown)=>v===undefined?"missing":v===null?"null":typeof v!=="string"?"type":v===""?"empty":!safeLabel(v)?"unsafe":null;
 const dateReason=(v:unknown)=>v===undefined?"missing":v===null?"null":typeof v!=="string"?"type":!date(v)?Number.isFinite(Date.parse(v))?"unsupported-format":"invalid-date":null;
 const quantityReason=(v:unknown)=>v===undefined?"missing":v===null?"null":typeof v!=="number"?"type":!quantity(v)?"out-of-range":null;
 for(const raw of rows){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)){unclassifiedRecords++;count("record.type");continue;}
  const r=raw as Record<string,unknown>;
  // V1 schema: ZoneId is optional and nullable; ConsumedUnit may be empty.
  if(r.ZoneId===undefined)observations.missingZoneId++;
  if(r.ConsumedUnit==="")observations.implicitConsumedUnit++;
  // Fixed field names and reason codes only; never log provider values.
  const checks=[
   ["ServiceName",labelReason(r.ServiceName)],["ConsumedUnit",r.ConsumedUnit===""?null:labelReason(r.ConsumedUnit)],["PricingUnit",labelReason(r.PricingUnit)],
   ["BillingPeriodStart",dateReason(r.BillingPeriodStart)],["ChargePeriodStart",dateReason(r.ChargePeriodStart)],["ChargePeriodEnd",dateReason(r.ChargePeriodEnd)],
   ["ConsumedQuantity",quantityReason(r.ConsumedQuantity)],["PricingQuantity",quantityReason(r.PricingQuantity)],
   ["SubscriptionId",r.SubscriptionId===undefined?"missing":r.SubscriptionId===null?"null":typeof r.SubscriptionId!=="string"?"type":null],
   ["ZoneId",r.ZoneId!==undefined&&r.ZoneId!==null&&typeof r.ZoneId!=="string"?"type":null],
   ["ChargePeriod",date(r.ChargePeriodStart)&&date(r.ChargePeriodEnd)&&Date.parse(r.ChargePeriodStart)>=Date.parse(r.ChargePeriodEnd)?"invalid-order":null]
  ];
  let rejected=false;
  for(const [field,reason] of checks){if(reason){count(field+"."+reason);rejected=true;}}
  // Preserve aggregate unsafe counts; subreasons may overlap.
  if(typeof r.ServiceName==="string"&&r.ServiceName!==""&&!safeLabel(r.ServiceName)){
   for(const reason of unsafeLabelReasons(r.ServiceName))count("ServiceName.unsafe."+reason);
   for(const category of characterCategories(r.ServiceName))count("ServiceName.character-category."+category);
  }
  if(rejected){unclassifiedRecords++;continue;}
  // Retain the validation boundary independently of diagnostics.
  if(!safeLabel(r.ServiceName)||!(r.ConsumedUnit===""||safeLabel(r.ConsumedUnit))||!safeLabel(r.PricingUnit)||!date(r.BillingPeriodStart)||!date(r.ChargePeriodStart)||!date(r.ChargePeriodEnd)||Date.parse(r.ChargePeriodStart)>=Date.parse(r.ChargePeriodEnd)||!quantity(r.ConsumedQuantity)||!quantity(r.PricingQuantity)||typeof r.SubscriptionId!=="string"||!(r.ZoneId===undefined||r.ZoneId===null||typeof r.ZoneId==="string")){unclassifiedRecords++;count("record.validation-mismatch");continue;}
  const period=new Date(r.BillingPeriodStart).toISOString();
  const key=JSON.stringify([r.ServiceName,r.ConsumedUnit,r.PricingUnit,period]);
  const dimension=JSON.stringify([key,r.SubscriptionId,r.ZoneId??null]);
  const start=Date.parse(r.ChargePeriodStart),end=Date.parse(r.ChargePeriodEnd);
  earliest=earliest===null?start:Math.min(earliest,start);
  latest=latest===null?end:Math.max(latest,end);
  if(reference!==null&&end>reference)futureEndRecords++;
  const identity=JSON.stringify([dimension,start,end]);
  const g=groups.get(key)??{service:r.ServiceName,unit:r.ConsumedUnit,unitMeaning:r.ConsumedUnit===""?"implicit-unverified":"explicit",pricingUnit:r.PricingUnit,period,records:0,consumedQuantity:0,pricingQuantity:0,explicitZeroConsumption:false,status:"recorded-only"};
  g.records++;
  // Duplicate interval/dimension records may represent distinct hidden SKUs.
  // Without a stable metric identifier, refuse to aggregate that group.
  const duplicate=seen.has(identity);
  if(duplicate)count("group.duplicate-interval");
  else{
   const list=intervals.get(dimension)??[];
   list.push({group:g,start,end});intervals.set(dimension,list);
  }
  if(start<Date.parse(period)){
   chargePeriodIntegrity.beforeBillingPeriodRecords++;
   count("group.charge-before-billing-period");
   g.status="unknown";g.consumedQuantity=null;g.pricingQuantity=null;
  }
  if(g.status!=="unknown"&&(!quantity((g.consumedQuantity??0)+r.ConsumedQuantity)||!quantity((g.pricingQuantity??0)+r.PricingQuantity)))count("group.quantity-overflow");
  if(seen.has(identity)||g.status==="unknown"||!quantity((g.consumedQuantity??0)+r.ConsumedQuantity)||!quantity((g.pricingQuantity??0)+r.PricingQuantity)){
   g.status="unknown";g.consumedQuantity=null;g.pricingQuantity=null;
  }else{
   g.consumedQuantity=(g.consumedQuantity??0)+r.ConsumedQuantity;
   g.pricingQuantity=(g.pricingQuantity??0)+r.PricingQuantity;
  }
  seen.add(identity);
  g.explicitZeroConsumption=g.status==="recorded-only"&&g.consumedQuantity===0;
  groups.set(key,g);
 }
 // Half-open diagnostic intervals: adjacency is not overlap. Sweep distinct intervals
 // in timestamp order, retaining the maximum end to detect nested overlaps.
 for(const list of intervals.values()){
  list.sort((a,b)=>a.start-b.start||a.end-b.end);
  let maxEnd=-Infinity;
  let hasGap=false;
  if(list[0].start>Date.parse(list[0].group.period))dimensionsStartingLate++;
  for(const {group,start,end} of list){
   if(maxEnd!==-Infinity&&start>maxEnd){gapCount++;hasGap=true;}
   if(start<maxEnd){
    chargePeriodIntegrity.overlappingIntervals++;
    count("group.overlapping-interval");
    group.status="unknown";group.consumedQuantity=null;group.pricingQuantity=null;group.explicitZeroConsumption=false;
   }else if(start===maxEnd)chargePeriodIntegrity.adjacentIntervals++;
   maxEnd=Math.max(maxEnd,end);
  }
  if(hasGap)dimensionsWithGaps++;
  oldestDimensionEnd=oldestDimensionEnd===null?maxEnd:Math.min(oldestDimensionEnd,maxEnd);
 }
 // Boundary age is not provider publication latency. Future ends and missing
 // observations cannot establish freshness; no billing end is inferred.
 const iso=(value:number|null)=>value===null?null:new Date(value).toISOString();
 const age=(value:number|null)=>reference===null||value===null||value>reference||futureEndRecords>0?null:reference-value;
 const temporalCoverage={
  status:intervals.size?"observed-only":"unknown",
  asOf:iso(reference),observedDimensions:intervals.size||null,
  earliestChargeStart:iso(earliest),latestChargeEnd:iso(latest),
  oldestDimensionLatestChargeEnd:iso(oldestDimensionEnd),
  internalGaps:intervals.size?gapCount:null,dimensionsWithInternalGaps:intervals.size?dimensionsWithGaps:null,
  dimensionsStartingAfterBillingStart:intervals.size?dimensionsStartingLate:null,
  futureChargeEndRecords:reference!==null&&intervals.size?futureEndRecords:null,
  latestBoundaryAgeMs:age(latest),oldestDimensionBoundaryAgeMs:age(oldestDimensionEnd),
  completeBillingCoverage:null,providerReportingDelayMs:null
 } as const;
 const sorted=[...groups.values()].sort((a,b)=>JSON.stringify([a.service,a.unit,a.pricingUnit,a.period]).localeCompare(JSON.stringify([b.service,b.unit,b.pricingUnit,b.period]),"en"));
 return {status:"diagnostic-only",groups:sorted,metrics:identifyRecordedMetrics(sorted,unclassifiedRecords),unclassifiedRecords,rejectionCounts,observations,chargePeriodIntegrity,temporalCoverage,quotaMapping:"unverified",confirmedHeadroom:null,admission:"blocked"} as const;
}
