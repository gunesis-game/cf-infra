import {AnalyticsFailure,describeFailure,analyticsRows as rows} from "./analytics-errors.ts";
/** Advisory analytics only. Never use these estimates as admission credentials. */
export const CEILINGS=Object.freeze({
 workers:{daily:50000,monthly:5000000},
 kvRead:{daily:50000,monthly:5000000},
 kvWrite:{daily:500,monthly:500000},
 kvDelete:{daily:500,monthly:500000},
 kvList:{daily:500,monthly:500000},
 durableObjects:{daily:50000,monthly:500000}
});
type Metric=keyof typeof CEILINGS;
type Period="daily"|"monthly";
type Query=(query:string,variables:Record<string,string>)=>Promise<unknown>;
export function headroom(metric:Metric,period:Period,value:unknown){
 const ceiling=CEILINGS[metric][period];
 if(typeof value!=="number"||!Number.isFinite(value)||value<0)return {ceiling,usage:null,estimatedRemaining:null,status:"unknown",confirmedRemaining:null};
 return {ceiling,usage:value,estimatedRemaining:Math.max(0,ceiling-Math.ceil(value)),status:value>=ceiling?"estimated-at-or-above-ceiling":"estimated-below-ceiling",confirmedRemaining:null};
}
export type BillingPeriod={plan:string;start:string;end:string};
export function workersBillingPeriod(periods:readonly BillingPeriod[]|null,now:Date){
 const candidates=(periods??[]).filter(p=>p.plan==="workers_paid"&&Date.parse(p.start)<=now.getTime()&&Date.parse(p.end)>now.getTime());
 return candidates.length===1?candidates[0]:null;
}
export function windows(now:Date,billing:BillingPeriod|null=null){
 const end=now.toISOString(),day=end.slice(0,10),month=day.slice(0,7)+"-01";
 return {daily:{start:day,end:day,from:day+"T00:00:00.000Z",to:end},monthly:{start:billing?.start.slice(0,10)??month,end:day,from:billing?.start??month+"T00:00:00.000Z",to:end}};
}
const workerQuery="query Usage($account:string!, $from:string!, $to:string!){viewer{accounts(filter:{accountTag:$account}){workersInvocationsAdaptive(limit:100,filter:{datetime_geq:$from,datetime_leq:$to}){sum{requests}}}}}";
const kvQuery="query Usage($account:string!, $start:Date!, $end:Date!){viewer{accounts(filter:{accountTag:$account}){kvOperationsAdaptiveGroups(limit:100,filter:{date_geq:$start,date_leq:$end}){sum{requests} dimensions{actionType}}}}}";
const doQuery="query Usage($account:string!, $start:Date!, $end:Date!){viewer{accounts(filter:{accountTag:$account}){durableObjectsInvocationsAdaptiveGroups(limit:100,filter:{date_geq:$start,date_leq:$end}){sum{requests}}}}}";
function count(row:any):number{
 const value=row?.sum?.requests;
 if(typeof value!=="number"||!Number.isFinite(value)||value<0)throw new AnalyticsFailure("invalid-metric");
 return value;
}
export async function measureUsage(query:Query,account:string,now=new Date(),subscriptions:readonly BillingPeriod[]|null=null){
 const billing=workersBillingPeriod(subscriptions,now);
 const periods=windows(now,billing);
 const report:Record<string,unknown>={};
 for(const period of ["daily","monthly"] as const){
  const w=periods[period],values:Partial<Record<Metric,number>>={},unavailable:string[]=[],failures:Record<string,unknown>={};
  try{
   const result=rows(await query(workerQuery,{account,from:w.from,to:w.to}),"workersInvocationsAdaptive");
   if(result.length!==1)throw new AnalyticsFailure("unexpected-aggregate");
   values.workers=count(result[0]);
  }catch(e){unavailable.push("workers");failures.workers=describeFailure(e);}
  try{
   const result=rows(await query(kvQuery,{account,start:w.start,end:w.end}),"kvOperationsAdaptiveGroups");
   const mapping={read:"kvRead",write:"kvWrite",delete:"kvDelete",list:"kvList"} as const;
   const found=new Set<string>();
   for(const row of result){
    const action=row?.dimensions?.actionType;
    if(!Object.hasOwn(mapping,action)||found.has(action))throw new AnalyticsFailure("unexpected-action");
    found.add(action);
    values[mapping[action as keyof typeof mapping]]=count(row);
   }
  }catch(e){failures.kv=describeFailure(e);for(const key of ["kvRead","kvWrite","kvDelete","kvList"] as const)delete values[key];unavailable.push("kv");}
  try{
   const result=rows(await query(doQuery,{account,start:w.start,end:w.end}),"durableObjectsInvocationsAdaptiveGroups");
   if(result.length!==1)throw new AnalyticsFailure("unexpected-aggregate");
   values.durableObjects=count(result[0]);
  }catch(e){unavailable.push("durableObjects");failures.durableObjects=describeFailure(e);}
  report[period]={window:w,metrics:Object.fromEntries((Object.keys(CEILINGS) as Metric[]).map(metric=>[metric,headroom(metric,period,values[metric])])),unavailable,failures,dateOnlyWindow:"UTC dates inclusive; may include usage before exact subscription start"};
 }
 return {asOf:now.toISOString(),monthlyBasis:billing?"active Workers Paid subscription period to date":"UTC calendar month fallback, billing period unavailable",billingPeriod:billing,quality:"sampled or delayed estimates",report,unmeasured:["billing-period authoritative usage","Workers CPU and shared SKU usage","Durable Object duration and WebSocket billing","KV and Durable Object storage","SQLite rows read/written"],admission:"blocked"};
}
export function analyticsClient(token:string):Query{
 if(!token)throw Error("Cloudflare token required");
 return async(query,variables)=>{
  const response=await fetch("https://api.cloudflare.com/client/v4/graphql",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({query,variables}),redirect:"error",signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw new AnalyticsFailure("transport-failure",response.status);
  return response.json();
 };
}
