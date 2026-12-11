import {test} from "node:test";
import assert from "node:assert/strict";
import {attachDomain} from "../attach-worker-domain.ts";
const account="a".repeat(32),zone="b".repeat(32),host="app.example.com",worker="cf-infra-app",policy="cf-infra-users";
function fixture(dns:unknown[]=[],attached=false){
  const writes:unknown[]=[];
  const domain={hostname:host,service:worker,zone_id:zone,enabled:true,previews_enabled:false};
  const responses:Record<string,unknown>={
    "access/identity_providers?per_page=100":[{id:"g",name:"Google",type:"google"}],
    "access/policies?per_page=100":[{id:"p",name:policy,decision:"allow",reusable:true,include:[{email:{email:"user@example.com"}}],require:[{login_method:{id:"g"}}],exclude:[]}],
    "access/apps?per_page=100":[{id:"app",name:worker,domain:host,type:"self_hosted",aud:"aud",allowed_idps:["g"],policies:[{id:"p"}]}],
    "access/organizations":{auth_domain:"team.cloudflareaccess.com"},
    ["zones/"+zone]:{id:zone,name:"example.com",status:"active",account:{id:account}},
    "workers/scripts":[{id:worker,tags:["cf-infra-managed"]}],
    ["workers/scripts/"+worker+"/settings"]:{bindings:[{name:"ACCESS_ISSUER",type:"plain_text",text:"https://team.cloudflareaccess.com"},{name:"ACCESS_AUDIENCE",type:"plain_text",text:"aud"}]},
    ["workers/scripts/"+worker+"/subdomain"]:{enabled:false,previews_enabled:false},
    ["workers/domains?hostname="+host]:attached?[domain]:[],
    ["workers/domains?service="+worker]:[],
    ["zones/"+zone+"/dns_records?name.exact="+host]:dns
  };
  const api={async get<T>(path:string):Promise<T>{assert.ok(Object.hasOwn(responses,path),path);return responses[path] as T;},async put<T>(path:string,body:unknown):Promise<T>{writes.push({path,body});return {} as T;},async post<T>():Promise<T>{throw Error("Unexpected POST");}};
  return {api,writes,responses};
}
test("attaches only a protected unused subdomain",async()=>{const {api,writes}=fixture();await attachDomain(api,account,worker,host,policy,zone);assert.deepEqual(writes,[{path:"workers/domains",body:{hostname:host,service:worker,zone_id:zone,enabled:true,previews_enabled:false}}]);});
test("existing DNS prevents attachment",async()=>{const {api,writes}=fixture([{type:"A"}]);await assert.rejects(attachDomain(api,account,worker,host,policy,zone),/Existing DNS/);assert.equal(writes.length,0);});
test("matching attachment is a no-op",async()=>{const {api,writes}=fixture([],true);await attachDomain(api,account,worker,host,policy,zone);assert.equal(writes.length,0);});
test("incorrect Access binding prevents attachment",async()=>{const {api,writes,responses}=fixture();responses["workers/scripts/"+worker+"/settings"]={bindings:[]};await assert.rejects(attachDomain(api,account,worker,host,policy,zone),/binding mismatch/);assert.equal(writes.length,0);});
