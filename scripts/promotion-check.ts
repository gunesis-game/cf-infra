import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import {packages} from "./release-check.ts";
function parts(v:string){
 if(!/^1\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v))throw Error("Stable v1 version required");
 return v.split(".").map(BigInt);
}
export function assertPromotion(version:string,metadata:readonly unknown[]){
 const target=parts(version);
 if(metadata.length!==packages.length)throw Error("Both package records required");
 const current=metadata.map((value,i)=>{
  const m=value as any;
  if(m?.name!=="@gunesis-game/"+packages[i]||m?.["dist-tags"]?.candidate!==version||m?.versions?.[version]?.version!==version)throw Error("Candidate pair mismatch");
  const latest=m["dist-tags"].latest;
  if(latest===undefined)return null;
  if(typeof latest!=="string"||m.versions?.[latest]?.version!==latest)throw Error("Invalid latest tag");
  const old=parts(latest);
  for(let j=0;j<3;j++){if(old[j]>target[j])throw Error("Refusing version downgrade");if(old[j]<target[j])break;}
  return latest;
 });
 if(current[0]!==current[1])throw Error("Existing latest tags differ; manual recovery required");
}
export async function checkPromotion(version:string,token:string){
 if(!token)throw Error("Registry token required");
 parts(version);
 const metadata=await Promise.all(packages.map(async name=>{
  const r=await fetch("https://npm.pkg.github.com/@gunesis-game%2f"+name,{headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw Error("Package metadata unavailable: "+name+" ("+r.status+")");
  return r.json();
 }));
 assertPromotion(version,metadata);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await checkPromotion(process.argv[2],process.env.NODE_AUTH_TOKEN??"");
