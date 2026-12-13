import {test} from "node:test";
import assert from "node:assert/strict";
import {assertLiveAdmission} from "../cost-admission.ts";
test("live operations are always refused",()=>{
 assert.throws(()=>assertLiveAdmission("worker-upload"),/Cost admission blocked/);
});
