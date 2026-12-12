import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,chmod,utimes} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {preparePackages} from "../package-kernel.ts";
import {packRelease} from "../pack-release.ts";
test("independent prepared releases produce identical pnpm tarballs",async()=>{
 const root=await mkdtemp(join(tmpdir(),"kernel-reproducible-"));
 try{
  const a=join(root,"first"),b=join(root,"second");
  const version=await preparePackages(process.cwd(),a);
  assert.equal(await preparePackages(process.cwd(),b),version);
  const path=join(b,"cf-kernel/src/sync.js");
  await chmod(path,0o600);await utimes(path,new Date("2001-01-01"),new Date("2001-01-01"));
  await chmod(join(b,"pnpm-plugin-cf-kernel/package.json"),0o600);
  const first=await packRelease(a,join(root,"archives-a"),version);
  const second=await packRelease(b,join(root,"archives-b"),version);
  assert.deepEqual(first,second);
  await assert.rejects(packRelease(b,join(root,"archives-b"),version));
 }finally{await rm(root,{recursive:true,force:true});}
});
