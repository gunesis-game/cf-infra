import {assertRegistration} from "../packages/cf-kernel/src/contract.ts";
import type {Plugin,GrantList} from "../packages/cf-kernel/src/contract.ts";
// Resource intent only. No quota, entitlement, cost or reuse claim is accepted.
export function deriveApplicationRequirements(registration: unknown) {
 const blocked=(reason:"invalid-registration"|"unsupported-capability")=>({status:"blocked",reason,resources:null,liveAdmission:"blocked"} as const);
 if (!registration || typeof registration!=="object" || !("plugins" in registration) || !("grants" in registration) || !Array.isArray(registration.plugins) || !registration.plugins.length) return blocked("invalid-registration");
 const plugins=registration.plugins as Plugin[], grants=registration.grants as GrantList;
 try { assertRegistration(plugins,grants); } catch { return blocked("invalid-registration"); }
 // Deployment v1 always attaches one hourly cron, even without scheduled hooks.
 // KV is not provisioned by the current deployment transport.
 if (Object.values(grants.plugins).some(g=>g.grants.some(c=>c!=="logger")) || plugins.some(p=>p.uses.some(c=>c!=="logger"))) return blocked("unsupported-capability");
 return {status:"resource-intent-only",reason:null,resources:{
   workers:1,accessApplications:1,reusableAccessPolicies:1,protectedDomains:1,cronTriggers:1,
   kvNamespaces:0,
   scheduledPlugins:plugins.filter(p=>p.schedule!==undefined).length,
   requestPlugins:plugins.filter(p=>typeof p.onRequest==="function").length
 },liveAdmission:"blocked"} as const;
}
