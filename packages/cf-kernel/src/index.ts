import { createAccessVerifier, stripAccessCredentials } from "./auth.ts";
import { assertRegistration } from "./contract.ts";
import { createRouter } from "./routing.ts";
import { duePlugins } from "./scheduling.ts";
import type { AccessConfig } from "./auth.ts";
import type { Plugin, GrantList, Context, Identity, GrantedCapabilities, Logger, ScheduleEvent } from "./contract.ts";

interface WorkerEnv {
  ACCESS_ISSUER: string;
  ACCESS_AUDIENCE: string;
}
interface Execution {
  waitUntil(work: Promise<unknown>): void;
}
interface Registration {
  readonly plugins: readonly Plugin[];
  readonly grants: GrantList;
}
const SYSTEM: Identity = Object.freeze({kind:"system", trigger:"schedule"});
const denied = () => new Response("Forbidden",{status:403,headers:{"Cache-Control":"no-store"}});
const failure = () => new Response("Internal Server Error",{status:500,headers:{"Cache-Control":"no-store"}});
const missing = () => new Response("Not Found",{status:404,headers:{"Cache-Control":"no-store"}});

function report(plugin: string, event: string) {
  // Do not log exceptions, request contents, credentials or identity claims.
  console.error(JSON.stringify({plugin,event}));
}
function logger(plugin:string):Logger {
  const emit=(level:"info"|"warn"|"error",message:string)=>{
    console[level](JSON.stringify({plugin,message:String(message).slice(0,1024)}));
  };
  return Object.freeze({info:(m:string)=>emit("info",m),warn:(m:string)=>emit("warn",m),error:(m:string)=>emit("error",m)});
}

export function createApp(registration: Registration) {
  assertRegistration(registration.plugins,registration.grants);
  // Snapshot registration so subsequent changes cannot alter grants or routing.
  const plugins = Object.freeze(registration.plugins.map(p=>Object.freeze({
    name:p.name,contract:p.contract,uses:Object.freeze([...p.uses]),schedule:p.schedule,
    onRequest:p.onRequest,onSchedule:p.onSchedule
  })));
  const grants = Object.freeze({plugins:Object.freeze(Object.fromEntries(plugins.map(p=>{
    const grant=registration.grants.plugins[p.name];
    return [p.name,Object.freeze({mount:grant.mount,grants:Object.freeze([...grant.grants])})];
  })))});
  for(const p of plugins) {
    if(p.uses.includes("kv") || grants.plugins[p.name].grants.includes("kv"))
      throw new Error("KV capability unavailable until quota-safe provisioning is implemented");
  }
  const router = createRouter(plugins,grants);
  const capabilities = new Map<string,GrantedCapabilities>(plugins.map(p=>[
    p.name,Object.freeze(grants.plugins[p.name].grants.includes("logger") && p.uses.includes("logger") ? {logger:logger(p.name)} : {})
  ]));
  let access: ReturnType<typeof createAccessVerifier> | undefined;
  let config: AccessConfig | undefined;
  function verifier(env: WorkerEnv) {
    if(!access || config?.issuer!==env.ACCESS_ISSUER || config?.audience!==env.ACCESS_AUDIENCE) {
      const next={issuer:env.ACCESS_ISSUER,audience:env.ACCESS_AUDIENCE};
      access=createAccessVerifier(next); config=next;
    }
    return access;
  }
  function context(plugin:Plugin,identity:Identity,execution:Execution):Context {
    return Object.freeze({identity,caps:capabilities.get(plugin.name)!,
      defer(work:Promise<unknown>){
        execution.waitUntil(Promise.resolve(work).catch(()=>report(plugin.name,"deferred-work-failed")));
      }
    });
  }
  return Object.freeze({
    async fetch(request:Request,env:WorkerEnv,execution:Execution):Promise<Response> {
      let identity:Identity|null;
      try { identity=await verifier(env).verify(request); }
      catch { return denied(); }
      if(!identity) return denied();
      const route=router.match(new URL(request.url).pathname);
      if(!route?.plugin.onRequest) return missing();
      const p=route.plugin;
      try {
        const result=await p.onRequest!(stripAccessCredentials(request),context(p,identity,execution));
        if(!(result instanceof Response)) throw new TypeError("Expected Response");
        return result;
      } catch {
        report(p.name,"request-failed"); return failure();
      }
    },
    async scheduled(event:ScheduleEvent,_env:WorkerEnv,execution:Execution):Promise<void> {
      const safeEvent=Object.freeze({scheduledTime:event.scheduledTime});
      for(const p of duePlugins(plugins,safeEvent)) {
        try { await p.onSchedule!(safeEvent,context(p,SYSTEM,execution)); }
        catch { report(p.name,"schedule-failed"); }
      }
    }
  });
}
