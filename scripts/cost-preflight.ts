import {resolve} from "node:path";
import {analyticsClient,measureUsage} from "./usage-headroom.ts";
import {inspectBillableUsage} from "./billable-usage.ts";
import {diagnostics} from "./usage-diagnostics.ts";
import {pathToFileURL} from "node:url";
type Reader={get<T>(path:string):Promise<T>};
type SpendPolicy={product_id:string;action:string;enabled:boolean;threshold_cents:number;current_state?:{status:string;balance_cents:number|null}};
export async function inspectCost(api:Reader){
  const inventory:Record<string,number>={};
  const unavailable:string[]=[];
  for(const [name,path] of Object.entries({workers:"workers/scripts",kv:"storage/kv/namespaces?per_page=1000",durableObjects:"workers/durable_objects/namespaces?per_page=1000",accessUsers:"access/users?per_page=1000"})){
    try{
      const rows=await api.get<unknown[]>(path);
      if(!Array.isArray(rows))throw Error("Invalid inventory");
      inventory[name]=rows.length;
    }catch{unavailable.push(name);}
  }
  const spend:Record<string,unknown>={};
  try{
    const rows=await api.get<SpendPolicy[]>("billing/spend-policies");
    if(!Array.isArray(rows))throw Error("Invalid policy collection");
    for(const product of ["workers","durable_objects"]){
      const caps=rows.filter(p=>p.product_id===product&&p.enabled===true&&p.action==="usage_block");
      spend[product]=caps.map(p=>({thresholdCents:p.threshold_cents,status:p.current_state?.status??"unknown",balanceCents:p.current_state?.balance_cents??null}));
    }
  }catch{unavailable.push("spendPolicies");}
  // Inventory and spend policies are not usage admission. Never infer a hard
  // usage ceiling from a snapshot, spending threshold, or empty response.
  return {inventory,spend,unavailable,admission:"blocked",blockers:["Account-wide daily and billing-period usage bounds not established","Provider-side pre-invocation admission not established","Storage usage and external account workloads not accounted for"]} as const;
}
export function readOnlyClient(account:string,token:string):Reader{
  if(!/^[a-f0-9]{32}$/.test(account)||!token)throw Error("Cloudflare configuration required");
  return {async get<T>(path:string):Promise<T>{
    const response=await fetch("https://api.cloudflare.com/client/v4/accounts/"+account+"/"+path,{headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(30000)});
    const data=await response.json();
    if(!response.ok||data.success!==true)throw Error("Inventory API unavailable");
    if(data.result_info?.cursor||data.result_info?.total_pages>1||data.result_info?.total_count>data.result?.length)throw Error("Incomplete inventory");
    return data.result as T;
  }};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const report=await inspectCost(readOnlyClient(process.env.CF_ACCOUNT_ID??"",process.env.CF_INFRA_TOKEN??""));
  const now=new Date();
  const diagnostic=await diagnostics(readOnlyClient(process.env.CF_ACCOUNT_ID??"",process.env.CF_INFRA_TOKEN??""),analyticsClient(process.env.CF_INFRA_TOKEN??""),process.env.CF_ACCOUNT_ID??"",now);
  const usage=await measureUsage(analyticsClient(process.env.CF_INFRA_TOKEN??""),process.env.CF_ACCOUNT_ID??"",now,diagnostic.activeSubscriptionPeriods);
  const billing=await inspectBillableUsage(readOnlyClient(process.env.CF_ACCOUNT_ID??"",process.env.CF_INFRA_TOKEN??""));
  console.log(JSON.stringify({...report,usage,diagnostic,billing},null,2));
  if(report.unavailable.length)process.exitCode=1;
}
