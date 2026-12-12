import {resolve} from "node:path";
import {assertLiveAdmission} from "./cost-admission.ts";
import {pathToFileURL} from "node:url";
import {client,validateAccess} from "./deploy-worker.ts";
import type {API} from "./deploy-worker.ts";
type Domain={hostname:string;service:string;zone_id:string;enabled:boolean;previews_enabled:boolean};
type Zone={id:string;name:string;status:string;account:{id:string}};
export async function attachDomain(api:API,account:string,name:string,hostname:string,policy:string,zoneId:string){
  if(!/^[a-f0-9]{32}$/.test(account)||! /^[a-f0-9]{32}$/.test(zoneId))throw Error("Explicit account and zone IDs required");
  const {issuer,audience}=await validateAccess(api,name,hostname,policy);
  const zone=await api.get<Zone>("zones/"+zoneId);
  if(zone.account?.id!==account||zone.status!=="active"||!hostname.endsWith("."+zone.name))throw Error("Active account-owned zone and non-apex hostname required");
  const scripts=await api.get<{id:string;tags?:string[]}[]>("workers/scripts");
  if(!scripts.some(s=>s.id===name&&s.tags?.includes("cf-infra-managed")))throw Error("Managed deployed Worker required");
  const path="workers/scripts/"+name;
  const settings=await api.get<{bindings?:{name:string;type:string;text?:string}[]}>(path+"/settings");
  for(const [key,value] of [["ACCESS_ISSUER",issuer],["ACCESS_AUDIENCE",audience]]){
    if(settings.bindings?.filter(b=>b.name===key&&b.type==="plain_text"&&b.text===value).length!==1)throw Error("Worker Access binding mismatch");
  }
  const sub=await api.get<{enabled:boolean;previews_enabled:boolean}>(path+"/subdomain");
  if(sub.enabled!==false||sub.previews_enabled!==false)throw Error("Disable workers.dev and previews before attaching");
  const domains=await api.get<Domain[]>("workers/domains?hostname="+encodeURIComponent(hostname));
  if(domains.length){
    if(domains.length===1&&domains[0].hostname===hostname&&domains[0].service===name&&domains[0].zone_id===zoneId&&domains[0].enabled===true&&domains[0].previews_enabled===false)return;
    throw Error("Conflicting domain attachment");
  }
  const other=await api.get<Domain[]>("workers/domains?service="+encodeURIComponent(name));
  if(other.length)throw Error("Worker already has a custom domain");
  const records=await api.get<unknown[]>("zones/"+zoneId+"/dns_records?name.exact="+encodeURIComponent(hostname));
  if(records.length)throw Error("Existing DNS records; refusing hostname takeover");
  await api.put("workers/domains",{hostname,service:name,zone_id:zoneId,enabled:true,previews_enabled:false});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  assertLiveAdmission("domain-attachment");
  await attachDomain(client(),process.env.CF_ACCOUNT_ID??"",process.env.WORKER_NAME??"",process.env.ACCESS_HOSTNAME??"",process.env.ACCESS_POLICY??"",process.env.CF_ZONE_ID??"");
  console.log("Protected custom domain configured");
}
