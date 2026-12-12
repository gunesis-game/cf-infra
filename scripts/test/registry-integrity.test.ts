import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {archiveName,archiveIntegrities,integrity,verifyArchive,downloadArchive} from "../registry-integrity.ts";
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

test("trusted redirect strips authorization permanently after leaving registry",async()=>{
 const calls:{url:string;auth:string|null}[]=[];
 const bytes=await downloadArchive(new URL("https://npm.pkg.github.com/archive"),"fake-token",async(input,init)=>{
  calls.push({url:String(input),auth:new Headers(init?.headers).get("authorization")});
  assert.equal(init?.redirect,"manual");
  if(calls.length===1)return new Response(null,{status:302,headers:{location:"https://pkg-containers.githubusercontent.com/blob?signature=test"}});
  if(calls.length===2)return new Response(null,{status:307,headers:{location:"https://npm.pkg.github.com/final"}});
  return new Response("archive");
 });
 assert.equal(bytes.toString(),"archive");
 assert.deepEqual(calls.map(c=>c.auth),["Bearer fake-token",null,null]);
});
test("same-origin redirects retain authorization",async()=>{
 let calls=0;
 await downloadArchive(new URL("https://npm.pkg.github.com/archive"),"fake-token",async(_,init)=>{
  assert.equal(new Headers(init?.headers).get("authorization"),"Bearer fake-token");
  return ++calls===1?new Response(null,{status:302,headers:{location:"/next"}}):new Response("archive");
 });
});
test("rejects untrusted hosts, downgrade, embedded credentials and excessive hops",async()=>{
 for(const target of ["https://evil.example/file","https://pkg-containers.githubusercontent.com.evil.example/file","http://pkg-containers.githubusercontent.com/file","https://user@pkg-containers.githubusercontent.com/file","https://pkg-containers.githubusercontent.com:444/file"]){
  let calls=0;
  await assert.rejects(downloadArchive(new URL("https://npm.pkg.github.com/archive"),"fake-token",async()=>{calls++;return new Response(null,{status:302,headers:{location:target}});}),/Untrusted/);
  assert.equal(calls,1);
 }
 await assert.rejects(downloadArchive(new URL("https://npm.pkg.github.com/archive"),"fake-token",async()=>new Response(null,{status:302,headers:{location:"/loop"}})),/excessive/i);
});

test("blocked redirect reports only DNS hostname, without URL secrets",async()=>{
 const initial=new URL("https://npm.pkg.github.com/archive");
 await assert.rejects(downloadArchive(initial,"secret-token",async()=>new Response(null,{status:302,headers:{location:"https://secret-user:secret-password@download.example.com/secret-path?signature=secret-query#secret-fragment"}})),(error:unknown)=>{
  assert.ok(error instanceof Error);
  assert.equal(error.message,"Untrusted registry download destination (hostname: download.example.com)");
  return true;
 });
 await assert.rejects(downloadArchive(initial,"secret-token",async()=>new Response(null,{status:302,headers:{location:"https://[::1]/private"}})),/hostname: \[non-DNS destination\]/);
});

test("observed GitHub npm download host is allowed without registry authorization",async()=>{
 const calls:string[]=[];
 const bytes=await downloadArchive(new URL("https://npm.pkg.github.com/archive"),"fake-token",async(input,init)=>{
  const url=new URL(String(input));calls.push(url.hostname);
  if(calls.length===1){assert.equal(new Headers(init?.headers).get("authorization"),"Bearer fake-token");return new Response(null,{status:302,headers:{location:"https://pkg-npm.githubusercontent.com/blob?signature=test"}});}
  assert.equal(new Headers(init?.headers).get("authorization"),null);
  return new Response("archive");
 });
 assert.deepEqual(calls,["npm.pkg.github.com","pkg-npm.githubusercontent.com"]);
 assert.equal(bytes.toString(),"archive");
 await assert.rejects(downloadArchive(new URL("https://npm.pkg.github.com/archive"),"fake-token",async()=>new Response(null,{status:302,headers:{location:"https://pkg-npm.githubusercontent.com.evil.example/blob"}})),/Untrusted/);
});
