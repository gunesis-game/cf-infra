import {test} from "node:test";
import assert from "node:assert/strict";
import {assertNoDrift,checkGenerated} from "../check-generated.ts";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
test("drift check rejects modified, untracked and ignored generated output",async()=>{
 const root=await mkdtemp(join(tmpdir(),"plugin-drift-"));
 try{
  const git=(...args:string[])=>execFileSync("git",args,{cwd:root,stdio:"ignore"});
  git("init");await mkdir(join(root,"plugins"));await writeFile(join(root,"plugins/index.ts"),"export default {};");await writeFile(join(root,".gitignore"),"*.ignored\n");
  git("add",".");git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","-m","fixture");
  checkGenerated(root);
  await writeFile(join(root,"plugins/index.ts"),"changed");assert.throws(()=>checkGenerated(root),/differ/);git("restore","plugins/index.ts");
  await writeFile(join(root,"plugins/extra.ts"),"extra");assert.throws(()=>checkGenerated(root),/differ/);await rm(join(root,"plugins/extra.ts"));
  await writeFile(join(root,"plugins/extra.ignored"),"extra");assert.throws(()=>checkGenerated(root),/differ/);
 }finally{await rm(root,{recursive:true,force:true});}
});
