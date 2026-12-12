// V1 service labels are display names, not stable catalog identifiers.
// Report exact safe label/unit combinations; never infer a quota mapping.
type Group={service:string;unit:string;pricingUnit:string;period:string;records:number;consumedQuantity:number|null;pricingQuantity:number|null;explicitZeroConsumption:boolean;status:"recorded-only"|"unknown"};
const safeLabel=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,79}$/.test(v)&&!/gh[pousr]_|github_pat_|[a-f0-9]{24,}/i.test(v);
const quantity=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER;
const date=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
export function classifyBillingRecords(rows:unknown[]){
 const groups=new Map<string,Group>();
 const seen=new Set<string>();
 let unclassifiedRecords=0;
 for(const raw of rows){
  if(!raw||typeof raw!=="object"){unclassifiedRecords++;continue;}
  const r=raw as Record<string,unknown>;
  if(!safeLabel(r.ServiceName)||!safeLabel(r.ConsumedUnit)||!safeLabel(r.PricingUnit)||!date(r.BillingPeriodStart)||!date(r.ChargePeriodStart)||!date(r.ChargePeriodEnd)||Date.parse(r.ChargePeriodStart)>=Date.parse(r.ChargePeriodEnd)||!quantity(r.ConsumedQuantity)||!quantity(r.PricingQuantity)||typeof r.SubscriptionId!=="string"||!(r.ZoneId===null||typeof r.ZoneId==="string")){unclassifiedRecords++;continue;}
  const period=new Date(r.BillingPeriodStart).toISOString();
  const key=JSON.stringify([r.ServiceName,r.ConsumedUnit,r.PricingUnit,period]);
  const identity=JSON.stringify([key,r.SubscriptionId,r.ZoneId,new Date(r.ChargePeriodStart).toISOString(),new Date(r.ChargePeriodEnd).toISOString()]);
  const g=groups.get(key)??{service:r.ServiceName,unit:r.ConsumedUnit,pricingUnit:r.PricingUnit,period,records:0,consumedQuantity:0,pricingQuantity:0,explicitZeroConsumption:false,status:"recorded-only"};
  g.records++;
  // Duplicate interval/dimension records may represent distinct hidden SKUs.
  // Without a stable metric identifier, refuse to aggregate that group.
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
 return {status:"diagnostic-only",groups:[...groups.values()].sort((a,b)=>JSON.stringify([a.service,a.unit,a.pricingUnit,a.period]).localeCompare(JSON.stringify([b.service,b.unit,b.pricingUnit,b.period]),"en")),unclassifiedRecords,quotaMapping:"unverified",confirmedHeadroom:null,admission:"blocked"} as const;
}
