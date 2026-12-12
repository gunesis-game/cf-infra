import {test} from "node:test";
import assert from "node:assert/strict";
import {verifyCandidate} from "../verify-registry.ts";
test("candidate metadata must identify exact version and integrity",()=>{
 const m={name:"@gunesis-game/cf-kernel","dist-tags":{candidate:"1.0.0"},versions:{"1.0.0":{version:"1.0.0",dist:{integrity:"sha512-YWJj"}}}};
 assert.doesNotThrow(()=>verifyCandidate(m,"cf-kernel","1.0.0"));
 assert.throws(()=>verifyCandidate(m,"cf-kernel","1.0.1"));
 assert.throws(()=>verifyCandidate({...m,"dist-tags":{latest:"1.0.0"}},"cf-kernel","1.0.0"));
 assert.throws(()=>verifyCandidate({...m,versions:{}},"cf-kernel","1.0.0"));
});
