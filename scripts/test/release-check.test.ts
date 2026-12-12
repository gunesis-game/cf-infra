import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {preparePackages} from "../package-kernel.ts";
import {checkRelease,checkRegistryPair} from "../release-check.ts";
test("coordinated release validates both prepared manifests",async()=>{
  const tmp=await mkdtemp(join(tmpdir(),"release-check-"));
  try{
    const root=join(tmp,"release"),version=await preparePackages(process.cwd(),root);
    await checkRelease(root,version);
    await assert.rejects(checkRelease(root,"2.0.0"),/contract v1/);
    const file=join(root,"pnpm-plugin-cf-kernel/package.json");
    const m=JSON.parse(await readFile(file,"utf8"));m.version="1.999.0";await writeFile(file,JSON.stringify(m));
    await assert.rejects(checkRelease(root,version),/Invalid release manifest/);
  }finally{await rm(tmp,{recursive:true,force:true});}
});
test("existing or ambiguous registry versions block the entire pair",()=>{
  assert.doesNotThrow(()=>checkRegistryPair([404,404]));
  for(const pair of [[200,404],[404,200],[403,404],[200,200],[500,404]])assert.throws(()=>checkRegistryPair(pair));
});

test("release checks reject missing packaged executable",async()=>{
 const tmp=await mkdtemp(join(tmpdir(),"release-executable-"));
 try{
  const root=join(tmp,"release"),version=await preparePackages(process.cwd(),root);
  await rm(join(root,"cf-kernel/src/plugin-check.js"));
  await assert.rejects(checkRelease(root,version));
 }finally{await rm(tmp,{recursive:true,force:true});}
});
