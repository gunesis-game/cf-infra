import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

type Rule = { email: {email:string} } | { login_method: {id:string} };
type Policy = {id:string; name:string; decision:string; include:Rule[]; require:Rule[]; exclude:Rule[]; reusable?:boolean};
type Provider = {id:string;name:string;type:string};
type App = {id:string;name:string;domain:string;type:string;allowed_idps:string[];auto_redirect_to_identity:boolean;policies?:{id:string}[];destinations?:{type:string;uri?:string;overrides?:unknown[]}[]};
type Api = {list<T>(path:string):Promise<T[]>; write<T>(method:"POST"|"PUT",path:string,body:unknown):Promise<T>};

export function managedName(name:string):string {
  if (!/^cf-infra-[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error("Expected cf-infra- prefixed resource name");
  return name;
}
export function emails(input:string):string[] {
  const list = [...new Set(input.split(",").map(x=>x.trim().toLowerCase()))].sort();
  if (!list.length || list.some(x=>! /^[a-z0-9.!#$%&'+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(x))) throw new Error("Explicit valid email allowlist required");
  return list;
}
export function googleProvider(providers:Provider[]):Provider {
  const matches=providers.filter(p=>p.name==="Google" && p.type==="google");
  if(matches.length!==1 || !matches[0].id) throw new Error("Existing Google provider missing or ambiguous");
  return matches[0];
}
export function policyBody(name:string,allowlist:string,googleId:string) {
  if(!googleId) throw new Error("Google identity provider ID required");
  return {name:managedName(name),decision:"allow",include:emails(allowlist).map(email=>({email:{email}})),require:[{login_method:{id:googleId}}],exclude:[]};
}
function sameRules(a:unknown[],b:unknown[]) {
  const sort=(v:unknown[])=>v.map(x=>JSON.stringify(x)).sort();
  return isDeepStrictEqual(sort(a),sort(b));
}
export function isManagedPolicy(p:Policy,id:string) {
  return p.reusable!==false && p.decision==="allow" && Array.isArray(p.include) && p.include.length>0 &&
    p.include.every(r=>Object.keys(r).length===1 && "email" in r && typeof r.email?.email==="string") &&
    Array.isArray(p.require) && sameRules(p.require,[{login_method:{id}}]) &&
    Array.isArray(p.exclude) && p.exclude.length===0;
}
export async function setupPolicy(api:Api,name:string,allowlist:string) {
  const google=googleProvider(await api.list<Provider>("identity_providers"));
  const body=policyBody(name,allowlist,google.id);
  const matches=(await api.list<Policy>("policies")).filter(p=>p.name===name);
  if(matches.length>1) throw new Error("Ambiguous policy");
  if(!matches.length) return api.write<Policy>("POST","policies",body);
  const old=matches[0];
  if(!isManagedPolicy(old,google.id)) throw new Error("Conflicting policy; review manually");
  if(sameRules(old.include,body.include)) return old;
  // Membership changes affect every app sharing this policy. Require explicit owner action.
  throw new Error("Existing policy membership differs; review shared policy membership before changing it");
}
export async function setupApp(api:Api,name:string,domain:string,policyName:string) {
  managedName(name);managedName(policyName);
  if(!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(domain)) throw new Error("Explicit hostname required");
  const google=googleProvider(await api.list<Provider>("identity_providers"));
  const policies=(await api.list<Policy>("policies")).filter(p=>p.name===policyName);
  if(policies.length!==1 || !isManagedPolicy(policies[0],google.id)) throw new Error("Approved Google-only reusable policy required");
  const policy=policies[0];
  const matches=(await api.list<App>("apps")).filter(a=>a.name===name || a.domain===domain || a.destinations?.some(d=>d.uri===domain));
  if(matches.length>1) throw new Error("Ambiguous Access application");
  const body={name,type:"self_hosted",domain,allowed_idps:[google.id],auto_redirect_to_identity:true,policies:[{id:policy.id,precedence:1}]};
  if(!matches.length) return api.write<App>("POST","apps",body);
  const old=matches[0];
  if(old.name===name && old.domain===domain && old.type==="self_hosted" &&
    isDeepStrictEqual(old.allowed_idps,[google.id]) && old.auto_redirect_to_identity===true &&
    isDeepStrictEqual(old.policies?.map(p=>p.id),[policy.id]) &&
    (!old.destinations || old.destinations.every(d=>d.type==="public" && d.uri===domain && !d.overrides?.length))) return old;
  throw new Error("Conflicting application; review manually");
}
function apiClient():Api {
  const account=process.env.CF_ACCOUNT_ID,token=process.env.CF_INFRA_TOKEN;
  if(!account || !/^[a-f0-9]{32}$/.test(account) || !token) throw new Error("CF_ACCOUNT_ID and CF_INFRA_TOKEN required");
  const base="https://api.cloudflare.com/client/v4/accounts/"+account+"/access/";
  async function call(method:string,path:string,body?:unknown) {
    const res=await fetch(base+path,{method,headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(30000)});
    const data=await res.json();
    if(!res.ok || data.success!==true) throw new Error("Cloudflare "+method+" failed: "+res.status+"; codes "+(data.errors??[]).map((e:{code:number})=>e.code).join(","));
    return data;
  }
  return {
    async list<T>(path:string):Promise<T[]> {
      const rows:T[]=[];
      for(let page=1;page<=100;page++){
        const data=await call("GET",path+"?per_page=100&page="+page);
        if(!Array.isArray(data.result)) throw new Error("Unexpected list response");
        rows.push(...data.result);
        if(data.result_info?.total_pages!==undefined ? page>=data.result_info.total_pages : data.result.length<100) return rows;
      }
      throw new Error("Pagination limit exceeded");
    },
    async write<T>(method:"POST"|"PUT",path:string,body:unknown):Promise<T> {return (await call(method,path,body)).result;}
  };
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const api=apiClient();
  const name=process.env.ACCESS_NAME??"";
  const result=process.argv[2]==="policy"?await setupPolicy(api,name,process.env.ACCESS_EMAILS??""):
    process.argv[2]==="app"?await setupApp(api,name,process.env.ACCESS_HOSTNAME??"",process.env.ACCESS_POLICY??""):null;
  if(!result) throw new Error("Expected policy or app command");
  console.log("Access resource ready: "+result.id);
}
