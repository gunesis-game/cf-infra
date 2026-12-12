import {packages} from "./release-check.ts";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
type Lookup={status:number;metadata?:unknown};
export function assertVersionsAbsent(version:string,results:readonly Lookup[]){
 if(!/^1\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)||results.length!==packages.length)throw Error("Exact coordinated release required");
 for(let i=0;i<packages.length;i++){
  const {status,metadata}=results[i],name=packages[i];
  if(status===404)continue;
  if(status!==200)throw Error("Registry metadata check failed: "+name+" ("+status+")");
  const m=metadata as any;
  if(m?.name!=="@gunesis-game/"+name||!m.versions||typeof m.versions!=="object"||Array.isArray(m.versions)||Object.keys(m.versions).length===0)throw Error("Invalid registry metadata: "+name);
  if(Object.hasOwn(m.versions,version))throw Error("Version already exists: "+name+"@"+version+"; review coordinated release");
 }
}
export async function preflight(version:string,token:string,request:typeof fetch=fetch){
 if(!token)throw Error("Registry token required");
 const results=await Promise.all(packages.map(async name=>{
  const r=await request("https://npm.pkg.github.com/@gunesis-game%2f"+name,{headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(30000)});
  return {status:r.status,metadata:r.status===200?await r.json():undefined};
 }));
 assertVersionsAbsent(version,results);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 await preflight(process.argv[2],process.env.NODE_AUTH_TOKEN??"");
 console.log("Both exact versions absent from registry metadata");
}
