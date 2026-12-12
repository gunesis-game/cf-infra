import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {checkPluginPackage} from "../src/plugin-check.ts";
test("standalone conformance checks runtime exports and adapter shape",async()=>{
 const root=await mkdtemp(join(tmpdir(),"plugin-check-"));
 try{
  await mkdir(join(root,"adapters"));await mkdir(join(root,"dist"));
  await writeFile(join(root,"package.json"),JSON.stringify({name:"example",version:"1.0.0",type:"module",peerDependencies:{"@gunesis-game/cf-kernel":"^1.0.0"},kernelPlugin:{adapters:"adapters/"},exports:{".":"./dist/index.js"}}));
  await writeFile(join(root,"adapters/index.ts"),'import { value } from "example";\nexport default {name:"example",contract:1,uses:[],onRequest(){return new Response(value)}};');
  await writeFile(join(root,"dist/index.js"),'export const value="ok";');
  assert.equal(await checkPluginPackage(root,true),"example");
  await writeFile(join(root,"dist/index.js"),'import { env } from "cloudflare:workers";\nexport const value=env;');
  await assert.rejects(checkPluginPackage(root),/Forbidden or undeclared/);
  await writeFile(join(root,"dist/index.js"),'import { x } from "./missing.js";\nexport const value=x;');
  await assert.rejects(checkPluginPackage(root),/escapes or misses/);
 }finally{await rm(root,{recursive:true,force:true});}
});
