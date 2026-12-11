import {test} from "node:test";
import assert from "node:assert/strict";
import {createApp} from "../src/index.ts";
import type {Plugin,Context} from "../src/contract.ts";
const env={ACCESS_ISSUER:"https://example.cloudflareaccess.com",ACCESS_AUDIENCE:"app"};
const execution={waitUntil(_work:Promise<unknown>){}};
const base:Plugin={name:"car",contract:1,uses:[]};
const grants={plugins:{car:{mount:"/car",grants:[]}}};
test("unauthenticated requests never invoke plugins, even on unmatched paths",async()=>{
  let invoked=0;
  const app=createApp({plugins:[{...base,onRequest(){invoked++;return new Response("ok");}}],grants});
  for(const path of ["/car","/other"]) assert.equal((await app.fetch(new Request("https://example.com"+path),env,execution)).status,403);
  assert.equal(invoked,0);
});
test("scheduled invocations are sequential, frozen and failure-isolated",async()=>{
  const calls:string[]=[];
  const car:Plugin={...base,schedule:"hourly",onSchedule(event,ctx){
    assert.ok(Object.isFrozen(event));assert.ok(Object.isFrozen(ctx));assert.ok(Object.isFrozen(ctx.identity));
    assert.deepEqual(ctx.identity,{kind:"system",trigger:"schedule"});
    assert.deepEqual(ctx.caps,{});calls.push("car");throw new Error("private");
  }};
  const other:Plugin={name:"other",contract:1,uses:["logger"],schedule:"daily",onSchedule(_event,ctx){
    assert.ok(Object.isFrozen(ctx.caps));assert.equal(typeof ctx.caps.logger?.info,"function");calls.push("other");
  }};
  const app=createApp({plugins:[car,other],grants:{plugins:{...grants.plugins,other:{mount:"/other",grants:["logger"]}}}});
  await app.scheduled({scheduledTime:Date.UTC(2026,11,11,0)},env,execution);
  assert.deepEqual(calls,["car","other"]);
  await app.scheduled({scheduledTime:Date.UTC(2026,11,11,1)},env,execution);
  assert.deepEqual(calls,["car","other","car"]);
});
test("KV grants fail closed until quota-safe backend exists",()=>{
  assert.throws(()=>createApp({plugins:[{...base,uses:["kv"]}],grants:{plugins:{car:{mount:"/car",grants:["kv"]}}}}),/KV capability unavailable/);
});
test("unused grants are not injected and deferred rejections are contained",async()=>{
  const pending:Promise<unknown>[]=[];
  const app=createApp({plugins:[{...base,schedule:"hourly",onSchedule(_event,ctx){
    assert.deepEqual(ctx.caps,{});ctx.defer(Promise.reject(new Error("private")));
  }}],grants:{plugins:{car:{mount:"/car",grants:["logger"]}}}});
  await app.scheduled({scheduledTime:Date.UTC(2026,11,11,1)},env,{waitUntil(work){pending.push(work);}});
  assert.equal(pending.length,1);await Promise.all(pending);
});
