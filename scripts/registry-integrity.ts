import {createHash} from "node:crypto";
import {readFile,lstat,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {packages} from "./release-check.ts";
export function archiveName(name:string,version:string){
 if(!packages.includes(name)||!/^1\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))throw Error("Invalid release coordinate");
 return "gunesis-game-"+name+"-"+version+".tgz";
}
export function integrity(bytes:Uint8Array){
 if(!bytes.length||bytes.length>10_000_000)throw Error("Invalid archive size");
 return "sha512-"+createHash("sha512").update(bytes).digest("base64");
}
export async function archiveIntegrities(root:string,version:string){
 const names=packages.map(name=>archiveName(name,version));
 if(!(await lstat(root)).isDirectory()||JSON.stringify((await readdir(root)).sort())!==JSON.stringify([...names].sort()))throw Error("Unexpected archive collection");
 const result:Record<string,string>={};
 for(const name of packages){
  const path=join(root,archiveName(name,version)),stat=await lstat(path);
  if(!stat.isFile()||stat.size>10_000_000)throw Error("Invalid archive entry");
  result[name]=integrity(await readFile(path));
 }
 return result;
}
export function verifyArchive(bytes:Uint8Array,advertised:string,expected:string){
 if(integrity(bytes)!==advertised||advertised!==expected)throw Error("Registry archive integrity mismatch");
}
const registryOrigin="https://npm.pkg.github.com";
// Only a normalized DNS hostname may appear in diagnostics. Never log URL
// paths, queries, fragments, embedded credentials or raw Location headers.
function diagnosticHost(url:URL){
 const host=url.hostname;
 return host.length<=253&&/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)?host:"[non-DNS destination]";
}
function trustedDownload(url:URL){
 return url.protocol==="https:"&&!url.username&&!url.password&&!url.port&&!url.hash&&(url.origin===registryOrigin||url.hostname==="pkg-npm.githubusercontent.com"||url.hostname==="pkg-containers.githubusercontent.com"||url.hostname==="objects.githubusercontent.com"||url.hostname==="release-assets.githubusercontent.com");
}
export async function downloadArchive(initial:URL,token:string,request:typeof fetch=fetch){
 if(!token||initial.origin!==registryOrigin||initial.username||initial.password||initial.search||initial.hash)throw Error("Unexpected registry archive URL");
 let url=new URL(initial.href),sendAuth=true;
 const signal=AbortSignal.timeout(30000);
 for(let hop=0;hop<=5;hop++){
  if(!trustedDownload(url))throw Error("Untrusted registry download destination (hostname: "+diagnosticHost(url)+")");
  if(url.origin!==registryOrigin)sendAuth=false;
  let response:Response;
  try{response=await request(url,{headers:sendAuth?{Authorization:"Bearer "+token}:{},redirect:"manual",signal});}
  catch{throw Error("Registry archive request failed");}
  if([301,302,303,307,308].includes(response.status)){
   const location=response.headers.get("location");
   await response.body?.cancel();
   if(!location||hop===5)throw Error("Invalid or excessive registry redirects");
   try{url=new URL(location,url);}catch{throw Error("Invalid registry redirect");}
   continue;
  }
  if(!response.ok||!response.body)throw Error("Registry archive unavailable ("+response.status+")");
  const chunks:Uint8Array[]=[];let length=0;
  for await(const chunk of response.body){length+=chunk.length;if(length>10_000_000)throw Error("Registry archive exceeds size limit");chunks.push(chunk);}
  return Buffer.concat(chunks);
 }
 throw Error("Excessive registry redirects");
}
export async function verifyRegistryArchives(root:string,version:string,token:string){
 if(!token)throw Error("Registry read token required");
 const expected=await archiveIntegrities(root,version);
 for(const name of packages){
  const headers={Authorization:"Bearer "+token};
  const meta=await fetch("https://npm.pkg.github.com/@gunesis-game%2f"+name,{headers,redirect:"error",signal:AbortSignal.timeout(30000)});
  if(!meta.ok)throw Error("Registry metadata unavailable: "+name+" ("+meta.status+")");
  const m=await meta.json(),v=m.versions?.[version],dist=v?.dist;
  if(m.name!=="@gunesis-game/"+name||m["dist-tags"]?.candidate!==version||v?.version!==version||dist?.integrity!==expected[name])throw Error("Registry candidate integrity mismatch: "+name);
  let url:URL;
  try{url=new URL(dist.tarball);}catch{throw Error("Invalid registry archive URL");}
  verifyArchive(await downloadArchive(url,token),dist.integrity,expected[name]);
  console.log("Verified registry archive: @gunesis-game/"+name+"@"+version);
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [mode,root,version]=process.argv.slice(2);
 if(mode==="digest")console.log(JSON.stringify(await archiveIntegrities(root,version)));
 else if(mode==="verify")await verifyRegistryArchives(root,version,process.env.NODE_AUTH_TOKEN??"");
 else throw Error("Expected digest or verify");
}
