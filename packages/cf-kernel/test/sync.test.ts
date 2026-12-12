import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {compatible,syncPlugins} from "../src/sync.ts";
test("stable exact and caret ranges",()=>{
  assert.ok(compatible("^1.0.0","1.4.0"));assert.ok(!compatible("^1.0.0","2.0.0"));assert.ok(!compatible("^1.2.0","1.1.0"));
  assert.ok(compatible("1.0.0","1.0.0"));assert.ok(!compatible("1.0.0","1.0.1"));assert.throws(()=>compatible("*","1.0.0"));
});
test("sync produces deterministic owned output and preserves it on failure",async()=>{
  const root=await mkdtemp(join(tmpdir(),"kernel-test-"));
  try{
    const put=async(path:string,value:unknown)=>writeFile(join(root,path),JSON.stringify(value));
    await mkdir(join(root,"node_modules/@gunesis-game/cf-kernel"),{recursive:true});
    await mkdir(join(root,"node_modules/example/adapters"),{recursive:true});
    await put("package.json",{type:"module",dependencies:{example:"1.0.0"}});
    await put("kernel.grants.json",{plugins:{example:{mount:"/example",grants:[]}}});
    await put("node_modules/@gunesis-game/cf-kernel/package.json",{name:"@gunesis-game/cf-kernel",version:"1.0.0"});
    await put("node_modules/example/package.json",{name:"example",version:"1.0.0",peerDependencies:{"@gunesis-game/cf-kernel":"^1.0.0"},kernelPlugin:{adapters:"adapters/"}});
    await writeFile(join(root,"node_modules/example/adapters/index.ts"),'export default {name:"example",contract:1,uses:[]};');
    await syncPlugins(root);
    const registration=await readFile(join(root,"plugins/index.ts"),"utf8");
    assert.ok(registration.includes("./example/index.ts"));
    await syncPlugins(root);
    assert.equal(await readFile(join(root,"plugins/index.ts"),"utf8"),registration);
    await put("kernel.grants.json",{plugins:{}});
    await assert.rejects(syncPlugins(root),/Missing grant/);
    assert.equal(await readFile(join(root,"plugins/index.ts"),"utf8"),registration);
    await put("package.json",{type:"module",dependencies:{}});
    await syncPlugins(root);
    assert.deepEqual((await readdir(join(root,"plugins"))).sort(),[".kernel-generated","index.ts"]);
    assert.ok(!(await readdir(root)).some(n=>n.startsWith(".kernel-sync-")));
  }finally{await rm(root,{recursive:true,force:true});}
});
test("refuses unmanaged output",async()=>{
  const root=await mkdtemp(join(tmpdir(),"kernel-test-"));
  try{
    await mkdir(join(root,"node_modules/@gunesis-game/cf-kernel"),{recursive:true});
    await mkdir(join(root,"plugins"));
    await writeFile(join(root,"package.json"),'{"type":"module"}');
    await writeFile(join(root,"kernel.grants.json"),'{"plugins":{}}');
    await writeFile(join(root,"node_modules/@gunesis-game/cf-kernel/package.json"),'{"name":"@gunesis-game/cf-kernel","version":"1.0.0"}');
    await assert.rejects(syncPlugins(root),/unmanaged/);
  }finally{await rm(root,{recursive:true,force:true});}
});
