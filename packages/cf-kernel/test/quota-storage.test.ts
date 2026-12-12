import {test} from "node:test";
import assert from "node:assert/strict";
import {sqliteQuotaStore} from "../src/quota-storage.ts";
import {quotaClient,QUOTA_OBJECT_NAME} from "../src/quota-client.ts";
import {createQuotaCoordinator} from "../src/quota.ts";
import type {TransactionalStorage} from "../src/quota-storage.ts";
test("persists reservations, does not write on denial, and survives reconstruction",async()=>{
  let raw="null",writes=0,syncs=0;
  const storage:TransactionalStorage={
    sql:{exec(query,...args){if(query.startsWith("SELECT"))return {toArray:()=>[{payload:raw}]};raw=String(args[0]);writes++;return {toArray:()=>[]};}},
    transactionSync(fn){return fn();},
    async sync(){syncs++;}
  };
  const budget={get:1,put:1,delete:1};
  const config={account:{daily:budget,monthly:budget},plugins:{car:{daily:budget,monthly:budget}}};
  const now=()=>Date.UTC(2026,11,12);
  assert.equal(await createQuotaCoordinator(config,sqliteQuotaStore(storage),now).reserve("car","put"),true);
  assert.equal(await createQuotaCoordinator(config,sqliteQuotaStore(storage),now).reserve("car","put"),false);
  assert.equal(writes,1);assert.equal(syncs,2);
});
test("missing quota row fails closed and durability failure rejects",async()=>{
  const storage:TransactionalStorage={sql:{exec(){return {toArray:()=>[]};}},transactionSync(fn){return fn();},async sync(){}};
  await assert.rejects(sqliteQuotaStore(storage).transact(previous=>({state:previous,result:true})),/missing/);
  storage.sql.exec=()=>({toArray:()=>[{payload:"null"}]});
  storage.sync=async()=>{throw Error("disk unavailable");};
  await assert.rejects(sqliteQuotaStore(storage).transact(previous=>({state:previous,result:true})),/disk unavailable/);
});
test("all clients select one deterministic private object",async()=>{
  const calls:string[]=[];
  const client=quotaClient({getByName(name){calls.push(name);return {async reserve(plugin,operation){calls.push(plugin,operation);return true;}};}});
  assert.equal(await client.reserve("car","get"),true);
  assert.deepEqual(calls,[QUOTA_OBJECT_NAME,"car","get"]);
});
