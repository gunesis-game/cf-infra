import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {preparePackages} from "../package-kernel.ts";
test("release output runs as native JavaScript and contains matching manifests",async()=>{
  const root=await mkdtemp(join(tmpdir(),"cf-kernel-release-"));
  try{
    const output=join(root,"packages");
    const version=await preparePackages(process.cwd(),output);
    const kernel=JSON.parse(await readFile(join(output,"cf-kernel/package.json"),"utf8"));
    const policy=JSON.parse(await readFile(join(output,"pnpm-plugin-cf-kernel/package.json"),"utf8"));
    assert.equal(kernel.version,version);assert.equal(policy.version,version);
    assert.equal(kernel.private,false);assert.equal(policy.private,false);
    assert.equal(policy.scripts,undefined);assert.equal(policy.dependencies,undefined);
    const runtime=await import(pathToFileURL(join(output,"cf-kernel/src/index.js")).href);
    assert.equal(typeof runtime.createApp,"function");
    const sync=await import(pathToFileURL(join(output,"cf-kernel/src/sync.js")).href);
    assert.equal(typeof sync.syncPlugins,"function");
    const config=await import(pathToFileURL(join(output,"pnpm-plugin-cf-kernel/pnpmfile.mjs")).href);
    assert.equal(config.hooks.updateConfig({}).minimumReleaseAge,10080);
    await assert.rejects(preparePackages(process.cwd(),output));
  }finally{await rm(root,{recursive:true,force:true});}
});
