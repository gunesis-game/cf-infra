import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {archiveName,archiveIntegrities,integrity,verifyArchive} from "../registry-integrity.ts";
import {packages} from "../release-check.ts";
test("archive verification binds downloaded bytes to independently expected digest",()=>{
 const bytes=Buffer.from("packed release"),digest=integrity(bytes);
 assert.doesNotThrow(()=>verifyArchive(bytes,digest,digest));
 assert.throws(()=>verifyArchive(Buffer.from("modified"),digest,digest),/mismatch/);
 assert.throws(()=>verifyArchive(bytes,digest,integrity(Buffer.from("different"))),/mismatch/);
 assert.throws(()=>archiveName("../x","1.0.0"));
});
test("archive collection must contain exactly the expected regular files",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"archive-integrity-"));
 try{
  for(const name of packages)await writeFile(join(dir,archiveName(name,"1.0.0")),name);
  const result=await archiveIntegrities(dir,"1.0.0");
  assert.equal(result["cf-kernel"],integrity(Buffer.from("cf-kernel")));
  await writeFile(join(dir,"extra"),"");await assert.rejects(archiveIntegrities(dir,"1.0.0"),/Unexpected/);
  await rm(join(dir,"extra"));const path=join(dir,archiveName("cf-kernel","1.0.0"));
  await rm(path);await symlink(join(dir,archiveName("pnpm-plugin-cf-kernel","1.0.0")),path);
  await assert.rejects(archiveIntegrities(dir,"1.0.0"),/Invalid archive/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
