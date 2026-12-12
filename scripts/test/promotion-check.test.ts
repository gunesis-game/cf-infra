import {test} from "node:test";
import assert from "node:assert/strict";
import {assertPromotion} from "../promotion-check.ts";
import {packages} from "../release-check.ts";
function pair(latest:(string|undefined)[],candidate="1.2.0"){
 return packages.map((name,i)=>({name:"@gunesis-game/"+name,"dist-tags":{candidate,...(latest[i]?{latest:latest[i]}:{})},versions:Object.fromEntries([candidate,...(latest[i]?[latest[i]]:[])].map(v=>[v,{version:v}]))}));
}
test("promotion allows first release and coordinated upgrades or idempotent tags",()=>{
 for(const previous of [[undefined,undefined],["1.1.0","1.1.0"],["1.2.0","1.2.0"]])assert.doesNotThrow(()=>assertPromotion("1.2.0",pair(previous)));
});
test("promotion refuses downgrades, partial tags, wrong candidates and invalid versions",()=>{
 for(const previous of [["1.3.0","1.3.0"],["1.2.1","1.2.1"],["1.1.0",undefined],["1.1.0","1.2.0"]])assert.throws(()=>assertPromotion("1.2.0",pair(previous)));
 assert.throws(()=>assertPromotion("1.2.0",pair([undefined,undefined],"1.3.0")));
 assert.throws(()=>assertPromotion("1.02.0",[]));
});
