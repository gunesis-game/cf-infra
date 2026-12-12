import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {prepareWorker} from "../prepare-worker.ts";
import {assertRegistration} from "../../packages/cf-kernel/src/contract.ts";
import registration from "../../apps/reference/plugins/index.ts";
import {readFile} from "node:fs/promises";
test("reference registration is valid and grants match the reviewed manifest",async()=>{
  assertRegistration(registration.plugins,registration.grants);
  assert.deepEqual(registration.grants,JSON.parse(await readFile("apps/reference/kernel.grants.json","utf8")));
  assert.deepEqual(registration.plugins[0].uses,["logger"]);
});
test("reference builds and executes as native JS; unauthenticated HTTP is denied",async()=>{
  const tmp=await mkdtemp(join(tmpdir(),"reference-build-"));
  try{
    const out=join(tmp,"modules");
    await prepareWorker(resolve("apps/reference"),resolve("packages/cf-kernel/src"),out);
    await writeFile(join(tmp,"package.json"),'{"type":"module"}');
    const {default:worker}=await import(pathToFileURL(join(out,"worker.js")).href);
    const env={ACCESS_ISSUER:"https://example.cloudflareaccess.com",ACCESS_AUDIENCE:"reference"};
    const execution={waitUntil(_work:Promise<unknown>){}};
    assert.equal((await worker.fetch(new Request("https://example.com/health"),env,execution)).status,403);
    await worker.scheduled({scheduledTime:Date.UTC(2026,11,12,1)},env,execution);
  }finally{await rm(tmp,{recursive:true,force:true});}
});
test("reference plugin contract returns minimal health data and handles unsupported methods",async()=>{
  const logs:string[]=[];
  const ctx={identity:{kind:"system",trigger:"schedule"} as const,caps:{logger:{info:(m:string)=>logs.push(m),warn(){},error(){}}},defer(){}};
  const plugin=registration.plugins[0];
  const result=await plugin.onRequest(new Request("https://example.com/health"),ctx);
  assert.deepEqual(await result.json(),{status:"ok",plugin:"reference-health",contract:1});
  assert.equal(result.headers.get("Cache-Control"),"no-store");
  assert.equal((await plugin.onRequest(new Request("https://example.com/health",{method:"POST"}),ctx)).status,405);
  await plugin.onSchedule({scheduledTime:Date.UTC(2026,11,12,1)},ctx);
  assert.deepEqual(logs,["Reference hourly invocation"]);
});
