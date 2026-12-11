import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {prepareWorker} from "../prepare-worker.ts";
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
