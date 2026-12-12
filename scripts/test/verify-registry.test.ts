import {test} from "node:test";
import assert from "node:assert/strict";
import {verifyCandidate,consumerBootstrap,verifyConfigPin} from "../verify-registry.ts";
test("candidate metadata must identify exact version and integrity",()=>{
 const m={name:"@gunesis-game/cf-kernel","dist-tags":{candidate:"1.0.0"},versions:{"1.0.0":{version:"1.0.0",dist:{integrity:"sha512-YWJj"}}}};
 assert.doesNotThrow(()=>verifyCandidate(m,"cf-kernel","1.0.0"));
 assert.throws(()=>verifyCandidate(m,"cf-kernel","1.0.1"));
 assert.throws(()=>verifyCandidate({...m,"dist-tags":{latest:"1.0.0"}},"cf-kernel","1.0.0"));
 assert.throws(()=>verifyCandidate({...m,versions:{}},"cf-kernel","1.0.0"));
});

test("bootstrap exempts only trusted organization and retains external release age",()=>{
 assert.match(consumerBootstrap,/bootConfig:\n  minimumReleaseAge: 10080\n  minimumReleaseAgeExclude:\n    - '@gunesis-game\/\*'/);
 const pin="sha512-"+Buffer.alloc(64,1).toString("base64");
 const config=consumerBootstrap+"configDependencies:\n  '@gunesis-game/pnpm-plugin-cf-kernel': 1.0.0\n";
 const lock="@gunesis-game/pnpm-plugin-cf-kernel@1.0.0:\n  integrity: "+pin;
 assert.doesNotThrow(()=>verifyConfigPin(config,lock,"1.0.0",pin));
 assert.throws(()=>verifyConfigPin(config.replace(": 1.0.0",": ^1.0.0"),lock,"1.0.0",pin));
 assert.throws(()=>verifyConfigPin(config,lock.replace(pin,"sha512-other"),"1.0.0",pin));
});

import {isAgeRejection} from "../policy-behavior.ts";
test("policy probe requires specific age rejection, not arbitrary command failure",()=>{
 assert.equal(isAgeRejection({code:1,output:"cf-policy-age-probe violates minimumReleaseAge"}),true);
 assert.equal(isAgeRejection({code:0,output:"cf-policy-age-probe violates minimumReleaseAge"}),false);
 assert.equal(isAgeRejection({code:1,output:"cf-policy-age-probe network error"}),false);
 assert.equal(isAgeRejection({code:1,output:"another package violates minimumReleaseAge"}),false);
});
