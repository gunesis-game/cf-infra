import {test} from "node:test";
import assert from "node:assert/strict";
import {scopedKV,validateBudget} from "../src/kv.ts";
test("namespace separation and reservation before backend access",async()=>{
  const calls:string[]=[];
  const backend={async get(k:string){calls.push(k);return null;},async put(k:string,v:string){calls.push(k+v);},async delete(k:string){calls.push(k);}};
  let allow=true;
  const reservation={async reserve(p:string,o:string){calls.push(p+":"+o);return allow;}};
  const kv=scopedKV("@gunesis-game/car",backend,reservation);
  await kv.get("state");
  assert.deepEqual(calls,["@gunesis-game/car:get","%40gunesis-game%2Fcar:state"]);
  allow=false;
  await assert.rejects(kv.delete("state"),/budget exhausted/);
  assert.equal(calls.length,3);
  await assert.rejects(kv.put("state","x".repeat(16385)),/16 KiB/);
  assert.equal(calls.length,3);
});
test("reject excessive or invalid quotas",()=>{
  validateBudget({get:100,put:10,delete:10});
  assert.throws(()=>validateBudget({get:50001,put:0,delete:0}));
  assert.throws(()=>validateBudget({get:0,put:-1,delete:0}));
});
