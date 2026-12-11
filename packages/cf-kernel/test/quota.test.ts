import {test} from "node:test";
import assert from "node:assert/strict";
import {createQuotaCoordinator} from "../src/quota.ts";
import type {AtomicQuotaStore,QuotaState} from "../src/quota.ts";
function store(){
  let state:QuotaState|null=null;
  let tail=Promise.resolve();
  const backend:AtomicQuotaStore={transact<T>(fn:(previous:QuotaState|null)=>{state:QuotaState|null;result:T}){
    const pending=tail.then(()=>{const next=fn(structuredClone(state));state=structuredClone(next.state);return next.result;});
    tail=pending.then(()=>{},()=>{});return pending;
  }};
  return backend;
}
const alloc=(daily:number,monthly:number)=>({daily:{get:daily,put:daily,delete:daily},monthly:{get:monthly,put:monthly,delete:monthly}});
const config={account:alloc(4,6),plugins:{car:alloc(2,3),other:alloc(2,3)}};
test("concurrent callers share atomic budgets across coordinators",async()=>{
  const shared=store(),now=()=>Date.UTC(2026,11,11);
  const a=createQuotaCoordinator(config,shared,now),b=createQuotaCoordinator(config,shared,now);
  const results=await Promise.all(Array.from({length:20},(_,i)=>(i%2?a:b).reserve("car","put")));
  assert.equal(results.filter(Boolean).length,2);
  assert.equal(await a.reserve("unknown","put"),false);
  assert.equal(await b.reserve("other","put"),true);
});
test("daily reset retains monthly accounting and rejects clock rollback",async()=>{
  let clock=Date.UTC(2026,11,11);
  const a=createQuotaCoordinator(config,store(),()=>clock);
  assert.ok(await a.reserve("car","put"));assert.ok(await a.reserve("car","put"));
  clock+=86400000;
  assert.ok(await a.reserve("car","put"));assert.equal(await a.reserve("car","put"),false);
  clock-=86400000;
  await assert.rejects(a.reserve("car","put"),/backwards/);
  clock=Date.UTC(2027,0,1);
  assert.ok(await a.reserve("car","put"));
});
test("rejects overallocated budgets and fails closed on store errors",async()=>{
  assert.throws(()=>createQuotaCoordinator({account:alloc(1,2),plugins:{car:alloc(2,3)}},store()));
  const a=createQuotaCoordinator(config,{async transact(){throw Error("Unavailable");}});
  await assert.rejects(a.reserve("car","put"),/Unavailable/);
});
