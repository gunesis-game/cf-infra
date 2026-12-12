import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile,readFile,symlink,chmod} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {preparePackages} from "../package-kernel.ts";
import {releaseDigest,verifyReleaseDigest} from "../release-integrity.ts";
test("release digest binds all bytes and paths to source commit and version",async()=>{
 const tmp=await mkdtemp(join(tmpdir(),"release-integrity-"));
 try{
  const a=join(tmp,"a"),b=join(tmp,"b"),commit="a".repeat(40);
  const version=await preparePackages(process.cwd(),a);await preparePackages(process.cwd(),b);
  const digest=await releaseDigest(a,version,commit);
  assert.equal(await releaseDigest(b,version,commit),digest);
  await verifyReleaseDigest(b,version,commit,digest);
  await assert.rejects(verifyReleaseDigest(b,version,"b".repeat(40),digest),/integrity mismatch/);
  const path=join(b,"cf-kernel/src/index.js"),original=await readFile(path);
  await chmod(path,0o644);await verifyReleaseDigest(b,version,commit,digest);
  await writeFile(path,Buffer.concat([original,Buffer.from("\n// modified")]));
  await assert.rejects(verifyReleaseDigest(b,version,commit,digest),/integrity mismatch/);
  await writeFile(path,original);
  const extra=join(b,"cf-kernel/extra.js");await writeFile(extra,"");
  await assert.rejects(verifyReleaseDigest(b,version,commit,digest),/integrity mismatch/);
  await rm(extra);await symlink(path,extra);
  await assert.rejects(verifyReleaseDigest(b,version,commit,digest),/Unsupported release entry/);
 }finally{await rm(tmp,{recursive:true,force:true});}
});
