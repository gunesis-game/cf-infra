import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {prepareWorker,prepareInstalledWorker} from "../prepare-worker.ts";
test("prepares native relative ES modules without a bundler",async()=>{
  const root=await mkdtemp(join(tmpdir(),"worker-build-"));
  try{
    await mkdir(join(root,"app"));
    await writeFile(join(root,"app/worker.ts"),'import { createApp } from "@gunesis-game/cf-kernel";\nexport default createApp({plugins:[],grants:{plugins:{}}});\n');
    await prepareWorker(join(root,"app"),resolve("packages/cf-kernel/src"),join(root,"out"));
    assert.match(await readFile(join(root,"out/worker.js"),"utf8"),/\.\/kernel\/index\.js/);
    assert.match(await readFile(join(root,"out/kernel/index.js"),"utf8"),/\.\/auth\.js/);
    await writeFile(join(root,"app/worker.ts"),'import x from "node:fs";\nexport default x;');
    await assert.rejects(prepareWorker(join(root,"app"),resolve("packages/cf-kernel/src"),join(root,"bad")),/Unsupported module import/);
    await writeFile(join(root,"app/worker.ts"),'export default import("./other.ts");');
    await assert.rejects(prepareWorker(join(root,"app"),resolve("packages/cf-kernel/src"),join(root,"bad")),/Dynamic loading/);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("production preparation requires exact installed JavaScript Kernel and never falls back",async()=>{
  const root=await mkdtemp(join(tmpdir(),"installed-worker-"));
  try{
    const app=join(root,"app"),kernel=join(app,"node_modules/@gunesis-game/cf-kernel"),src=join(kernel,"src");
    await mkdir(src,{recursive:true});
    await writeFile(join(app,"worker.ts"),'import { createApp } from "@gunesis-game/cf-kernel";\nexport default createApp();\n');
    await writeFile(join(app,"package.json"),JSON.stringify({dependencies:{"@gunesis-game/cf-kernel":"1.0.0"}}));
    await writeFile(join(app,"pnpm-lock.yaml"),"fixture\n");
    const manifest={name:"@gunesis-game/cf-kernel",version:"1.0.0",type:"module",exports:{".":{default:"./src/index.js"},"./contract":{default:"./src/contract.js"}}};
    await writeFile(join(kernel,"package.json"),JSON.stringify(manifest));
    await writeFile(join(src,"index.ts"),"export const createApp=()=>null;\n");
    await assert.rejects(prepareInstalledWorker(app,join(root,"missing")),/JavaScript required/);
    await writeFile(join(src,"index.js"),"export const createApp=()=>42;\n");
    await writeFile(join(src,"contract.js"),"export {};\n");
    await prepareInstalledWorker(app,join(root,"out"));
    assert.equal(await readFile(join(root,"out/kernel/index.js"),"utf8"),"export const createApp=()=>42;\n");
    await writeFile(join(src,"index.js"),'import "./index.ts";\nexport const createApp=()=>42;\n');
    await assert.rejects(prepareInstalledWorker(app,join(root,"ts")),/must be JavaScript/);
    await writeFile(join(kernel,"package.json"),JSON.stringify({...manifest,version:"1.0.1"}));
    await assert.rejects(prepareInstalledWorker(app,join(root,"wrong")),/manifest mismatch/);
    await rm(kernel,{recursive:true});await mkdir(join(root,"outside"));
    await symlink(join(root,"outside"),kernel,"dir");
    await assert.rejects(prepareInstalledWorker(app,join(root,"escape")),/escapes application/);
  }finally{await rm(root,{recursive:true,force:true});}
});
