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
export function windows(now:Date){
 const end=now.toISOString(),day=end.slice(0,10),month=day.slice(0,7)+"-01";
 return {daily:{start:day,end:day,from:day+"T00:00:00.000Z",to:end},monthly:{start:month,end:day,from:month+"T00:00:00.000Z",to:end}};
}
const workerQuery="query Usage($account:string!, $from:string!, $to:string!){viewer{accounts(filter:{accountTag:$account}){workersInvocationsAdaptive(limit:100,filter:{datetime_geq:$from,datetime_leq:$to}){sum{requests}}}}}";
const kvQuery="query Usage($account:string!, $start:Date!, $end:Date!){viewer{accounts(filter:{accountTag:$account}){kvOperationsAdaptiveGroups(limit:100,filter:{date_geq:$start,date_leq:$end}){sum{requests} dimensions{actionType}}}}}";
const doQuery="query Usage($account:string!, $start:Date!, $end:Date!){viewer{accounts(filter:{accountTag:$account}){durableObjectsInvocationsAdaptiveGroups(limit:100,filter:{date_geq:$start,date_leq:$end}){sum{requests}}}}}";
function rows(response:unknown,key:string):any[]{
 const r=response as any;
 if(r?.errors?.length||!Array.isArray(r?.data?.viewer?.accounts)||r.data.viewer.accounts.length!==1)throw Error("Analytics response unavailable");
 const result=r.data.viewer.accounts[0][key];
 if(!Array.isArray(result)||result.length===0||result.length>=100)throw Error("Empty or incomplete analytics");
 return result;
}
function count(row:any):number{
 const value=row?.sum?.requests;
 if(typeof value!=="number"||!Number.isFinite(value)||value<0)throw Error("Invalid usage");
 return value;
}
export async function measureUsage(query:Query,account:string,now=new Date()){
 const periods=windows(now);
 const report:Record<string,unknown>={};
 for(const period of ["daily","monthly"] as const){
  const w=periods[period],values:Partial<Record<Metric,number>>={},unavailable:string[]=[];
  try{
   const result=rows(await query(workerQuery,{account,from:w.from,to:w.to}),"workersInvocationsAdaptive");
   if(result.length!==1)throw Error("Unexpected aggregate");
   values.workers=count(result[0]);
  }catch{unavailable.push("workers");}
  try{
   const result=rows(await query(kvQuery,{account,start:w.start,end:w.end}),"kvOperationsAdaptiveGroups");
   const mapping={read:"kvRead",write:"kvWrite",delete:"kvDelete",list:"kvList"} as const;
   const found=new Set<string>();
   for(const row of result){
    const action=row?.dimensions?.actionType;
    if(!Object.hasOwn(mapping,action)||found.has(action))throw Error("Unexpected KV action");
    found.add(action);
    values[mapping[action as keyof typeof mapping]]=count(row);
   }
  }catch{for(const key of ["kvRead","kvWrite","kvDelete","kvList"] as const)delete values[key];unavailable.push("kv");}
  try{
   const result=rows(await query(doQuery,{account,start:w.start,end:w.end}),"durableObjectsInvocationsAdaptiveGroups");
   if(result.length!==1)throw Error("Unexpected aggregate");
   values.durableObjects=count(result[0]);
  }catch{unavailable.push("durableObjects");}
  report[period]={window:w,metrics:Object.fromEntries((Object.keys(CEILINGS) as Metric[]).map(metric=>[metric,headroom(metric,period,values[metric])])),unavailable};
 }
 return {asOf:now.toISOString(),monthlyBasis:"UTC calendar month, not verified billing period",quality:"sampled or delayed estimates",report,unmeasured:["billing-period authoritative usage","Workers CPU and shared SKU usage","Durable Object duration and WebSocket billing","KV and Durable Object storage","SQLite rows read/written"],admission:"blocked"};
}
export function analyticsClient(token:string):Query{
 if(!token)throw Error("Cloudflare token required");
 return async(query,variables)=>{
  const response=await fetch("https://api.cloudflare.com/client/v4/graphql",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({query,variables}),redirect:"error",signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw Error("Analytics API unavailable");
  return response.json();
 };
}
