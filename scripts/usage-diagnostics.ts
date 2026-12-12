type Query=(query:string,variables:Record<string,string>)=>Promise<unknown>;
type Reader={get<T>(path:string):Promise<T>};
export function billingPeriods(raw:unknown,now:Date){
 if(!Array.isArray(raw))throw Error("Invalid subscription collection");
 return raw.flatMap(s=>{
  if(!s||typeof s!=="object")throw Error("Invalid subscription");
  const start=s.current_period_start,end=s.current_period_end;
  if(typeof start!=="string"||typeof end!=="string")return [];
  const a=Date.parse(start),b=Date.parse(end);
  if(!Number.isFinite(a)||!Number.isFinite(b)||a>=b||now.getTime()<a||now.getTime()>=b)return [];
  return [{plan:typeof s.rate_plan?.id==="string"?s.rate_plan.id:"unknown",start:new Date(a).toISOString(),end:new Date(b).toISOString()}];
 });
}
const datasets=[
 {metric:"workerCpuPercentiles",node:"workersInvocationsAdaptive",fields:"quantiles{cpuTimeP50 cpuTimeP99}",time:true,keys:["cpuTimeP50","cpuTimeP99"],group:"quantiles"},
 {metric:"durableObjectCpuRaw",node:"durableObjectsPeriodicGroups",fields:"sum{cpuTime}",time:false,keys:["cpuTime"],group:"sum"},
 {metric:"kvStorageRawMaximum",node:"kvStorageAdaptiveGroups",fields:"max{byteCount keyCount}",time:false,keys:["byteCount","keyCount"],group:"max"},
 {metric:"durableObjectStorageRawMaximum",node:"durableObjectsStorageGroups",fields:"max{storedBytes}",time:false,keys:["storedBytes"],group:"max"}
] as const;
export async function diagnostics(api:Reader,query:Query,account:string,now=new Date()){
 const end=now.toISOString(),day=end.slice(0,10),from=day+"T00:00:00.000Z";
 let periods:ReturnType<typeof billingPeriods>|null=null;
 try{periods=billingPeriods(await api.get<unknown>("subscriptions"),now);}catch{}
 const measurements:Record<string,unknown>={};
 for(const d of datasets){
  try{
   const variables=d.time?{account,from,to:end}:{account,from:day,to:day};
   const scalar=d.time?"Time":"Date";
   const filter=d.time?"datetime_geq:$from,datetime_leq:$to":"date_geq:$from,date_leq:$to";
   const q="query Diagnostic($account:string!,$from:"+scalar+"!,$to:"+scalar+"!){viewer{accounts(filter:{accountTag:$account}){"+d.node+"(limit:100,filter:{"+filter+"}){"+d.fields+"}}}}";
   const r=await query(q,variables) as any;
   const accounts=r?.data?.viewer?.accounts;
   const rows=accounts?.[0]?.[d.node];
   if(r?.errors?.length||accounts?.length!==1||!Array.isArray(rows)||rows.length!==1)throw Error("Ambiguous analytics");
   const values:Record<string,number>={};
   for(const key of d.keys){
    const v=rows[0]?.[d.group]?.[key];
    if(typeof v!=="number"||!Number.isFinite(v)||v<0)throw Error("Invalid metric");
    values[key]=v;
   }
   measurements[d.metric]={status:"diagnostic-only",values};
  }catch{measurements[d.metric]={status:"unknown",values:null};}
 }
 return {asOf:end,activeSubscriptionPeriods:periods,measurements,confirmed:{workerCpuMs:null,durableObjectDurationGbSeconds:null,accountKvStorageBytes:null,accountDurableObjectStorageBytes:null,billingPeriodUsage:null},admission:"blocked"};
}
