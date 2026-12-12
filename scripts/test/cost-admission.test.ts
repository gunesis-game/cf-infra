import {test} from "node:test";
import assert from "node:assert/strict";
import {assertLiveAdmission} from "../cost-admission.ts";
import {spawnSync} from "node:child_process";
import {resolve} from "node:path";
test("all live activation entrypoints fail closed even with apparent authorization",()=>{
 for(const op of ["worker-upload","domain-attachment"] as const)assert.throws(()=>assertLiveAdmission(op),/Cost admission blocked/);
 for(const script of ["deploy-worker.ts","attach-worker-domain.ts"]){
  const result=spawnSync(process.execPath,[resolve("scripts",script)],{encoding:"utf8",env:{...process.env,CF_ACCOUNT_ID:"a".repeat(32),CF_INFRA_TOKEN:"test-only-fake",CONFIRM:"true",COST_APPROVED:"true"}});
  assert.equal(result.status,1);assert.match(result.stderr,/Cost admission blocked/);
  assert.ok(!result.stderr.includes("test-only-fake"));
 }
});
