import {test} from "node:test";
import assert from "node:assert/strict";
import {describeRestFailure,RestFailure,transportFailure} from "../rest-errors.ts";
import {inspectCost,readOnlyClient} from "../cost-preflight.ts";
test("even empty inventory and enabled spend policies cannot authorize activation",async()=>{
 const report=await inspectCost({async get<T>(path:string){return (path==="billing/spend-policies"?[{product_id:"workers",enabled:true,action:"usage_block",threshold_cents:0,current_state:{status:"below_limit",balance_cents:0}}]:[]) as T;}});
 assert.equal(report.admission,"blocked");
 assert.equal(report.inventory.workers,0);
 assert.equal(report.unavailable.length,0);
});
test("missing permissions remain unknown rather than zero usage",async()=>{
 const report=await inspectCost({async get<T>(){throw Error("403");}});
 assert.equal(report.admission,"blocked");assert.equal(report.unavailable.length,5);assert.deepEqual(report.inventory,{});
});

test("read-only REST HTTP failures are classified before parsing private bodies",async t=>{
 const fixtures=[[400,"invalid-request"],[401,"authentication-failure"],[403,"authorization-failure"],[404,"endpoint-unavailable"],[405,"endpoint-unavailable"],[410,"endpoint-unavailable"],[422,"invalid-request"],[429,"rate-limited"],[408,"timeout"],[504,"timeout"],[500,"provider-failure"],[503,"provider-failure"],[418,"unexpected-http-status"]] as const;
 const mock=t.mock.method(globalThis,"fetch",async()=>new Response("private provider body",{status:500}));
 const client=readOnlyClient("a".repeat(32),"private-token");
 for(const [status,reason] of fixtures){
  mock.mock.mockImplementation(async()=>new Response("private provider body",{status}));
  await assert.rejects(client.get("billable/usage/billable-metrics"),error=>error instanceof RestFailure&&error.message===reason&&describeRestFailure(error)===reason);
 }
});
test("read-only REST rejects malformed, rejected and incomplete envelopes",async t=>{
 const mock=t.mock.method(globalThis,"fetch",async()=>new Response("{}"));
 const client=readOnlyClient("a".repeat(32),"private-token");
 const fixtures=[
  ["not json","invalid-response"],["null","invalid-response"],["{}","invalid-response"],
  [JSON.stringify({success:false,errors:[{message:"private"}]}),"api-rejected"],
  [JSON.stringify({success:true}),"invalid-response"],
  [JSON.stringify({success:true,result:[],result_info:{cursor:"private"}}),"incomplete-response"],
  [JSON.stringify({success:true,result:[],result_info:{total_pages:2}}),"incomplete-response"],
  [JSON.stringify({success:true,result:[],result_info:{total_count:1}}),"incomplete-response"],
  [JSON.stringify({success:true,result:[],result_info:{total_count:"0"}}),"invalid-response"]
 ] as const;
 for(const [body,reason] of fixtures){
  mock.mock.mockImplementation(async()=>new Response(body));
  await assert.rejects(client.get("fixture"),error=>describeRestFailure(error)===reason);
 }
 mock.mock.mockImplementation(async()=>new Response(JSON.stringify({success:true,result:[],result_info:{total_pages:1,total_count:0}})));
 assert.deepEqual(await client.get("fixture"),[]);
});
test("read-only REST transport failures never retain raw errors or causes",async t=>{
 const mock=t.mock.method(globalThis,"fetch",async()=>{throw Error("private network error");});
 const client=readOnlyClient("a".repeat(32),"private-token");
 await assert.rejects(client.get("fixture"),error=>error instanceof RestFailure&&error.message==="network-failure"&&error.cause===undefined);
 mock.mock.mockImplementation(async()=>{throw new DOMException("private timeout","TimeoutError");});
 await assert.rejects(client.get("fixture"),error=>describeRestFailure(error)==="timeout");
 assert.equal(transportFailure(Error("private"),AbortSignal.abort()).reason,"timeout");
 assert.equal(describeRestFailure(Error("private")),"transport-failure");
 assert.equal(describeRestFailure(new RestFailure("private")),"transport-failure");
});
