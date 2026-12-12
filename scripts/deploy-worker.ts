import {readFile,readdir,lstat} from "node:fs/promises";
import {assertLiveAdmission} from "./cost-admission.ts";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {gzipSync} from "node:zlib";

type Module = {name:string;code:string};
export type API = {get<T>(path:string):Promise<T>;put<T>(path:string,body:unknown):Promise<T>;post<T>(path:string,body:unknown):Promise<T>};
const cron="0 * * * *";
const managed="cf-infra-managed";
const compatibility="2026-12-01";

export function metadata(issuer:string,audience:string,modules:Module[]){
  if(!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||!audience)throw Error("Valid Access issuer and audience required");
  if(!modules.some(m=>m.name==="worker.js"))throw Error("Missing worker.js");
  const names=new Set<string>();
  for(const m of modules){
    if(!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.js$/.test(m.name)||names.has(m.name))throw Error("Unsafe or duplicate module");
    names.add(m.name);
  }
  if(modules.length>100||gzipSync(modules.map(m=>m.code).join("\n")).length>1_500_000)throw Error("Module budget exceeded");
  const digest=createHash("sha256").update(JSON.stringify([issuer,audience,compatibility,modules])).digest("hex");
  return {main_module:"worker.js",compatibility_date:compatibility,bindings:[{name:"ACCESS_ISSUER",type:"plain_text",text:issuer},{name:"ACCESS_AUDIENCE",type:"plain_text",text:audience}],tags:[managed],annotations:{"workers/tag":digest},observability:{enabled:false}};
}
export function multipart(meta:ReturnType<typeof metadata>,modules:Module[]){
  const form=new FormData();
  form.append("metadata",new Blob([JSON.stringify(meta)],{type:"application/json"}));
  for(const m of modules)form.append(m.name,new Blob([m.code],{type:"application/javascript+module"}),m.name);
  return form;
}
export async function readModules(root:string,prefix=""):Promise<Module[]>{
  const out:Module[]=[];
  for(const entry of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    const path=join(root,entry.name);
    if(entry.isDirectory())out.push(...await readModules(path,prefix+entry.name+"/"));
    else if(entry.isFile()&&entry.name.endsWith(".js"))out.push({name:prefix+entry.name,code:await readFile(path,"utf8")});
    else throw Error("Deployment directory must contain only regular JS modules");
  }
  return out;
}
type Script={id:string;tags?:string[]};
type App={id:string;name:string;domain:string;type:string;aud:string;allowed_idps:string[];policies?:{id:string}[];destinations?:{type:string;uri?:string;overrides?:unknown[]}[]};
type Policy={id:string;name:string;decision:string;reusable?:boolean;include:Record<string,unknown>[];require:Record<string,unknown>[];exclude:unknown[]};
type Provider={id:string;name:string;type:string};
export async function validateAccess(api:API,name:string,hostname:string,policyName:string){
  if(!/^cf-infra-[a-z0-9-]{1,48}$/.test(name)||!/^cf-infra-[a-z0-9-]{1,63}$/.test(policyName)||! /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/.test(hostname))throw Error("Explicit managed names and hostname required");
  // Refuse ambiguous pagination rather than silently ignoring later resources.
  const providers=await api.get<Provider[]>("access/identity_providers?per_page=100");
  const google=providers.filter(p=>p.name==="Google"&&p.type==="google");
  if(google.length!==1)throw Error("Existing Google provider required");
  const policies=await api.get<Policy[]>("access/policies?per_page=100");
  const approved=policies.filter(p=>p.name===policyName);
  if(approved.length!==1)throw Error("Approved reusable policy required");
  const policy=approved[0];
  if(policy.decision!=="allow"||policy.reusable===false||!policy.include?.length||!policy.include.every(r=>Object.keys(r).length===1&&typeof (r.email as {email?:unknown})?.email==="string")||policy.require?.length!==1||(policy.require[0].login_method as {id?:string})?.id!==google[0].id||policy.exclude?.length!==0)throw Error("Policy must restrict explicit identities to Google");
  const apps=await api.get<App[]>("access/apps?per_page=100");
  const matching=apps.filter(a=>a.domain===hostname);
  if(matching.length!==1)throw Error("Preconfigured Access app required");
  const app=matching[0];
  if(!app.name.startsWith("cf-infra-")||app.type!=="self_hosted"||app.allowed_idps?.length!==1||app.allowed_idps[0]!==google[0].id||app.policies?.length!==1||app.policies[0].id!==policy.id||app.destinations?.some(d=>d.type!=="public"||d.uri!==hostname||d.overrides?.length))throw Error("Access app configuration conflicts");
  const org=await api.get<{auth_domain:string}>("access/organizations");
  if(!app.aud||! /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(org.auth_domain))throw Error("Invalid Access configuration");
  return {issuer:"https://"+org.auth_domain,audience:app.aud};
}
export async function deploy(api:API,name:string,hostname:string,policyName:string,modules:Module[]){
  const {issuer,audience}=await validateAccess(api,name,hostname,policyName);
  const meta=metadata(issuer,audience,modules);
  const scripts=await api.get<Script[]>("workers/scripts");
  const existing=scripts.find(s=>s.id===name);
  if(existing&&!existing.tags?.includes(managed))throw Error("Refusing unmanaged Worker");
  const path="workers/scripts/"+name;
  // Initial deployment is deliberately staged without attaching any public route.
  if(existing){
    const sub=await api.get<{enabled:boolean;previews_enabled:boolean}>(path+"/subdomain");
    if(sub.enabled!==false||sub.previews_enabled!==false)await api.post(path+"/subdomain",{enabled:false,previews_enabled:false});
    const settings=await api.get<{annotations?:Record<string,string>}>(path+"/settings");
    if(settings.annotations?.["workers/tag"]!==meta.annotations["workers/tag"])await api.put(path,multipart(meta,modules));
  }else{
    await api.put(path,multipart(meta,modules));
  }
  const sub=await api.get<{enabled:boolean;previews_enabled:boolean}>(path+"/subdomain");
  if(sub.enabled!==false||sub.previews_enabled!==false)await api.post(path+"/subdomain",{enabled:false,previews_enabled:false});
  const schedules=await api.get<{schedules:{cron:string}[]}>(path+"/schedules");
  if(!Array.isArray(schedules.schedules))throw Error("Unexpected schedule response");
  if(schedules.schedules.length!==1||schedules.schedules[0].cron!==cron)await api.put(path+"/schedules",[{cron}]);
}
export function client():API{
  const account=process.env.CF_ACCOUNT_ID,token=process.env.CF_INFRA_TOKEN;
  if(!account||! /^[a-f0-9]{32}$/.test(account)||!token)throw Error("Cloudflare configuration required");
  async function call<T>(method:string,path:string,body?:unknown):Promise<T>{
    if(method!=="GET")assertLiveAdmission("worker-upload");
    const form=body instanceof FormData;
    const response=await fetch("https://api.cloudflare.com/client/v4/"+(path.startsWith("zones/")||path.startsWith("zones?")?path:"accounts/"+account+"/"+path),{method,headers:{Authorization:"Bearer "+token,...(form?{}:{"Content-Type":"application/json"})},body:body===undefined?undefined:form?body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(30000)});
    const result=await response.json();
    if(!response.ok||result.success!==true)throw Error("Cloudflare "+method+" failed: "+response.status+"; codes "+(result.errors??[]).map((e:{code:number})=>e.code).join(","));
    if(result.result_info?.total_pages>1)throw Error("Paginated resource collection requires review");
    return result.result as T;
  }
  return {get:path=>call("GET",path),put:(path,body)=>call("PUT",path,body),post:(path,body)=>call("POST",path,body)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  assertLiveAdmission("worker-upload");
  if(!process.argv[2]||!(await lstat(process.argv[2])).isDirectory())throw Error("Prepared module directory required");
  await deploy(client(),process.env.WORKER_NAME??"",process.env.ACCESS_HOSTNAME??"",process.env.ACCESS_POLICY??"",await readModules(process.argv[2]));
  console.log("Worker uploaded; public domain attachment is a separate step");
}
