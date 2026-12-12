import {RestFailure,httpFailure,transportFailure} from "./rest-errors.ts";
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
    const signal=AbortSignal.timeout(30000);
    let response:Response;
    try{response=await fetch("https://api.cloudflare.com/client/v4/accounts/"+account+"/"+path,{headers:{Authorization:"Bearer "+token},redirect:"error",signal});}catch(error){throw transportFailure(error,signal);}
    if(!response.ok)throw httpFailure(response.status);
    let data:any;
    try{data=await response.json();}catch(error){
      if(signal.aborted||error instanceof DOMException&&error.name==="TimeoutError")throw new RestFailure("timeout");
      if(error instanceof SyntaxError)throw new RestFailure("invalid-response");
      throw transportFailure(error,signal);
    }
    if(!data||typeof data!=="object"||Array.isArray(data)||typeof data.success!=="boolean")throw new RestFailure("invalid-response");
    if(!data.success)throw new RestFailure("api-rejected");
    if(!Object.hasOwn(data,"result"))throw new RestFailure("invalid-response");
    const info=data.result_info;
    if(info!==undefined&&info!==null){
      if(typeof info!=="object"||Array.isArray(info))throw new RestFailure("invalid-response");
      if(info.cursor||info.total_pages>1||info.total_count>data.result?.length)throw new RestFailure("incomplete-response");
      for(const key of ["total_pages","total_count"]){
        if(info[key]!==undefined&&(!Number.isSafeInteger(info[key])||info[key]<0))throw new RestFailure("invalid-response");
      }
      if(info.total_count!==undefined&&!Array.isArray(data.result))throw new RestFailure("invalid-response");
    }
    return data.result as T;
  }};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const report=await inspectCost(readOnlyClient(process.env.CF_ACCOUNT_ID??"",process.env.CF_INFRA_TOKEN??""));
  const now=new Date();
  const diagnostic=await diagnostics(readOnlyClient(process.env.CF_ACCOUNT_ID??"",process.env.CF_INFRA_TOKEN??""),analyticsClient(process.env.CF_INFRA_TOKEN??""),process.env.CF_ACCOUNT_ID??"",now);
  const usage=await measureUsage(analyticsClient(process.env.CF_INFRA_TOKEN??""),process.env.CF_ACCOUNT_ID??"",now,diagnostic.activeSubscriptionPeriods);
  const billing=await inspectBillableUsage(readOnlyClient(process.env.CF_ACCOUNT_ID??"",process.env.CF_INFRA_TOKEN??""),now);
  console.log(JSON.stringify({...report,usage,diagnostic,billing},null,2));
  if(report.unavailable.length)process.exitCode=1;
}
