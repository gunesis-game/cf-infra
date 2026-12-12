import {test} from "node:test";
import assert from "node:assert/strict";
import {deriveApplicationRequirements as derive} from "../application-requirements.ts";
import reference from "../../apps/reference/plugins/index.ts";
const plugin={name:"example",contract:1,uses:["logger"],onRequest(){return new Response("ok")}};
const grants={plugins:{example:{mount:"/example",grants:["logger"]}}};
test("reference intent matches the current protected Worker delivery profile",()=>{
 const r=derive(reference);
 assert.equal(r.status,"resource-intent-only");
 assert.deepEqual(r.resources,{workers:1,accessApplications:1,reusableAccessPolicies:1,protectedDomains:1,cronTriggers:1,kvNamespaces:0,scheduledPlugins:1,requestPlugins:1});
 assert.equal(r.liveAdmission,"blocked");
});
test("plugins share one Worker and the fixed deployment cron",()=>{
 const r=derive({plugins:[plugin,{...plugin,name:"second"}],grants:{plugins:{...grants.plugins,second:{mount:"/second",grants:["logger"]}}}});
 assert.equal(r.resources?.workers,1);assert.equal(r.resources?.cronTriggers,1);assert.equal(r.resources?.scheduledPlugins,0);assert.equal(r.resources?.requestPlugins,2);
});
test("KV grants or use cannot silently provision unsupported infrastructure",()=>{
 for(const uses of [["logger"],["kv"]]){
 const r=derive({plugins:[{...plugin,uses}],grants:{plugins:{example:{mount:"/example",grants:["logger","kv"]}}}});
 assert.equal(r.reason,"unsupported-capability");assert.equal(r.resources,null);
 }
});
test("invalid registration blocks without emitting supplied names",()=>{
 for(const r of [null,{}, {plugins:[],grants:{plugins:{}}},{plugins:[plugin,plugin],grants},{plugins:[plugin],grants:{plugins:{}}},{plugins:[{...plugin,schedule:"hourly"}],grants},{plugins:[{...plugin,uses:["private-invalid"]}],grants}]){
 const result=derive(r);assert.equal(result.status,"blocked");assert.equal(result.resources,null);assert.ok(!JSON.stringify(result).includes("private-invalid"));
 }
});
