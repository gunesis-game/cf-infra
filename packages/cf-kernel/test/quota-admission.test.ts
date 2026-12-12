import {test} from "node:test";
import assert from "node:assert/strict";
import {boundedReservation} from "../src/quota-admission.ts";
import {createQuotaCoordinator,WRITE_RESERVATION_BYTES} from "../src/quota.ts";
import type {AtomicQuotaStore,QuotaState} from "../src/quota.ts";
test("concurrent denied or failed calls consume invocation attempt budget",async()=>{
  let calls=0;
  const guard=boundedReservation({async reserve(){calls++;if(calls===1)throw Error("offline");return false;}},2);
  const results=await Promise.allSettled(Array.from({length:10},()=>guard.reserve("car","get")));
  assert.equal(calls,2);assert.equal(results.filter(r=>r.status==="rejected").length,1);
});
test("storage charges persist across periods and deletes do not refund",async()=>{
  let state:QuotaState|null=null;
  const store:AtomicQuotaStore={async transact(fn){const next=fn(state);state=next.state;return next.result;}};
  let clock=Date.UTC(2026,11,12);
  const budget={daily:{get:4,put:4,delete:4},monthly:{get:20,put:20,delete:20}};
  const a=createQuotaCoordinator({account:budget,plugins:{car:budget},storage:{account:WRITE_RESERVATION_BYTES,plugins:{car:WRITE_RESERVATION_BYTES}}},store,()=>clock);
  assert.equal(await a.reserve("car","put"),true);
  assert.equal(await a.reserve("car","delete"),true);
  clock=Date.UTC(2027,0,1);
  assert.equal(await a.reserve("car","put"),false);
  assert.equal(await a.reserve("car","get"),true);
});
