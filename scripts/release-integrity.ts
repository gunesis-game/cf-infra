import {createHash} from "node:crypto";
import {lstat,readdir,readFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {checkRelease,packages} from "./release-check.ts";
export async function releaseDigest(root:string,version:string,commit:string){
 if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))throw Error("Exact source commit required");
 if(!(await lstat(root)).isDirectory())throw Error("Invalid release directory");
 const hash=createHash("sha256");
 const add=(value:string|Buffer)=>{const bytes=Buffer.from(value);hash.update(String(bytes.length)+":");hash.update(bytes);};
 add("cf-kernel-release-v1");add(commit);add(version);
 const entries=(await readdir(root)).sort();
 if(JSON.stringify(entries)!==JSON.stringify([...packages].sort()))throw Error("Unexpected release directories");
 let count=0,total=0;
 async function walk(relative:string){
  const path=join(root,relative),stat=await lstat(path);
  if(stat.isDirectory()){
   add("directory");add(relative);
   for(const name of (await readdir(path)).sort()){
    if(!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name))throw Error("Unsupported release filename");
    await walk(relative+"/"+name);
   }
  }else{
   if(!stat.isFile())throw Error("Unsupported release entry");
   if(++count>256||stat.size>2_000_000||(total+=stat.size)>10_000_000)throw Error("Release size limit exceeded");
   add("file");add(relative);add(await readFile(path));
  }
 }
 for(const name of entries)await walk(name);
 await checkRelease(root,version);
 return hash.digest("hex");
}
export async function verifyReleaseDigest(root:string,version:string,commit:string,expected:string){
 if(!/^[a-f0-9]{64}$/.test(expected)||await releaseDigest(root,version,commit)!==expected)throw Error("Release integrity mismatch");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [mode,root,version,commit,digest]=process.argv.slice(2);
 if(mode==="digest")console.log(await releaseDigest(root,version,commit));
 else if(mode==="verify")await verifyReleaseDigest(root,version,commit,digest);
 else throw Error("Expected digest or verify");
}
