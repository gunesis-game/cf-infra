import {test} from "node:test";
import assert from "node:assert/strict";
import {assertVersionsAbsent,preflight} from "../registry-preflight.ts";
import {packages} from "../release-check.ts";
const absent={status:404};
const present=(name:string,version:string)=>({status:200,metadata:{name:"@gunesis-game/"+name,versions:{[version]:{version}}}});
test("package metadata distinguishes missing packages and new versions",()=>{
 assert.doesNotThrow(()=>assertVersionsAbsent("1.0.0",[absent,absent]));
 assert.doesNotThrow(()=>assertVersionsAbsent("1.1.0",packages.map(name=>present(name,"1.0.0"))));
 for(const pair of [[present(packages[0],"1.0.0"),absent],[absent,present(packages[1],"1.0.0")],[{status:405},absent],[{status:403},absent],[{status:500},absent],[{status:200,metadata:{}},absent]])assert.throws(()=>assertVersionsAbsent("1.0.0",pair));
});
test("preflight reads package-level metadata without version-specific endpoints",async()=>{
 const urls:string[]=[];
 await preflight("1.0.0","test-token",async(input,options)=>{
  urls.push(String(input));assert.equal(options?.redirect,"error");
  return new Response(null,{status:404});
 });
 assert.deepEqual(urls,packages.map(name=>"https://npm.pkg.github.com/@gunesis-game%2f"+name));
});
