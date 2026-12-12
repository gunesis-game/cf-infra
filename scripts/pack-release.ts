import {execFileSync} from "node:child_process";
import {chmod,mkdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {checkRelease,packages} from "./release-check.ts";
import {archiveIntegrities} from "./registry-integrity.ts";
export async function packRelease(root:string,output:string,version:string){
 root=resolve(root);output=resolve(output);
 await checkRelease(root,version);
 if(process.versions.node.split(".")[0]!=="26")throw Error("Node 26 required");
 const env={...process.env,CI:"true",TZ:"UTC"};
 if(execFileSync("pnpm",["--version"],{encoding:"utf8",env}).trim()!=="12.29.0")throw Error("Pinned pnpm required");
 await mkdir(output);
 // Artifact transfers and job umasks can alter permissions; normalize package files.
 for(const name of packages){
  const dir=join(root,name);
  const {readdir,lstat}=await import("node:fs/promises");
  async function normalize(path:string){
   const st=await lstat(path);
   if(st.isDirectory()){
    await chmod(path,0o755);
    for(const child of await readdir(path))await normalize(join(path,child));
   }else if(st.isFile()){
    await chmod(path,name==="cf-kernel"&&[join(dir,"src/sync.js"),join(dir,"src/plugin-check.js")].includes(path)?0o755:0o644);
   }else throw Error("Unsupported package entry");
  }
  await normalize(dir);
  execFileSync("pnpm",["pack","--pack-destination",output],{cwd:dir,env,stdio:["ignore","pipe","pipe"]});
 }
 return archiveIntegrities(output,version);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [root,output,version]=process.argv.slice(2);
 if(!root||!output||!version)throw Error("Prepared directory, archive directory and version required");
 console.log(JSON.stringify(await packRelease(root,output,version)));
}
