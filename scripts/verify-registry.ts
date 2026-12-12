import {execFileSync} from "node:child_process";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {packages} from "./release-check.ts";
import {verifyPolicyBehavior} from "./policy-behavior.ts";
export function verifyCandidate(meta:unknown,name:string,version:string){
  const m=meta as {name?:string;visibility?:string;["dist-tags"]?:Record<string,string>;versions?:Record<string,{version?:string;dist?:{integrity?:string}} >};
  if(m.name!=="@gunesis-game/"+name||m["dist-tags"]?.candidate!==version||m.versions?.[version]?.version!==version||!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(m.versions[version].dist?.integrity??""))throw Error("Invalid candidate metadata: "+name);
}
export const consumerBootstrap="packages: []\nbootConfig:\n  minimumReleaseAge: 10080\n  minimumReleaseAgeExclude:\n    - '@gunesis-game/*'\n  minimumReleaseAgeStrict: true\n";
export function verifyConfigPin(config:string,lock:string,version:string,expected:string){
 if(!/^sha512-[A-Za-z0-9+/]{86}==$/.test(expected))throw Error("Expected verified SHA-512 pin");
 if(!config.includes("configDependencies:")||!config.split("\n").some(line=>line.trim().replace(/['"]/g,"")==="@gunesis-game/pnpm-plugin-cf-kernel: "+version)||!lock.includes("@gunesis-game/pnpm-plugin-cf-kernel")||!lock.includes(expected))throw Error("Missing exact configuration dependency and verified lockfile integrity");
}
export async function verifyRegistry(version:string,token:string){
  if(!/^1\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)||!token)throw Error("Exact v1 version and read token required");
  const headers={Authorization:"Bearer "+token};
  let policyIntegrity="";
  for(const name of packages){
    const response=await fetch("https://api.github.com/orgs/gunesis-game/packages/npm/"+name,{headers:{...headers,Accept:"application/vnd.github+json"},redirect:"error"});
    if(!response.ok)throw Error("Package visibility check failed: "+name+" ("+response.status+")");
    const p=await response.json();
    if(p.visibility!=="public"||p.repository?.full_name!=="gunesis-game/cf-infra")throw Error("Package must be public and linked to cf-infra: "+name);
    const meta=await fetch("https://npm.pkg.github.com/@gunesis-game%2f"+name,{headers,redirect:"error"});
    if(!meta.ok)throw Error("Registry metadata unavailable: "+name);
    const metadata=await meta.json();
    verifyCandidate(metadata,name,version);
    console.log("Verified public visibility, repository linkage and candidate tag: @gunesis-game/"+name+"@"+version);
    if(name==="pnpm-plugin-cf-kernel")policyIntegrity=metadata.versions[version].dist.integrity;
  }
  const root=await mkdtemp(join(tmpdir(),"registry-consumer-"));
  try{
    await writeFile(join(root,"package.json"),JSON.stringify({name:"registry-consumer",private:true,type:"module",scripts:{"plugins:sync":"cf-plugins-sync"}}));
    await writeFile(join(root,".npmrc"),"registry=https://npm.pkg.github.com/gunesis-game/\n");
    await writeFile(join(root,"pnpm-workspace.yaml"),consumerBootstrap);
    const pnpm=(args:string[])=>execFileSync("pnpm",args,{cwd:root,encoding:"utf8",stdio:["ignore","pipe","pipe"],env:{...process.env,CI:"true"}});
    if(pnpm(["--version"]).trim()!=="12.29.0")throw Error("Pinned pnpm required");
    pnpm(["add","--config","--save-exact","@gunesis-game/pnpm-plugin-cf-kernel@"+version]);
    const config=await readFile(join(root,"pnpm-workspace.yaml"),"utf8");
    verifyConfigPin(config,await readFile(join(root,"pnpm-lock.yaml"),"utf8"),version,policyIntegrity);
    console.log("Installed exact configuration dependency and verified boot lockfile SHA-512");
    pnpm(["add","--save-exact","--ignore-scripts","@gunesis-game/cf-kernel@"+version]);
    pnpm(["install","--frozen-lockfile","--ignore-scripts"]);
    console.log("Installed exact kernel dependency and verified frozen lockfile");
    await verifyPolicyBehavior(root);
    pnpm(["install","--frozen-lockfile","--ignore-scripts"]);
    console.log("Restored consumer configuration and verified frozen lockfile again");
    await writeFile(join(root,"kernel.grants.json"),'{"plugins":{}}');
    pnpm(["run","plugins:sync"]);
    const registration=await import(pathToFileURL(join(root,"plugins/index.ts")).href);
    if(registration.default.plugins.length!==0)throw Error("Unexpected plugin registration");
    console.log("Plugin synchronization passed: expected empty registration");
    const kernel=await import(pathToFileURL(join(root,"node_modules/@gunesis-game/cf-kernel/src/index.js")).href);
    if(typeof kernel.createApp!=="function")throw Error("Kernel runtime unavailable");
    console.log("Kernel runtime import and createApp export verified");
  }finally{await rm(root,{recursive:true,force:true});}
  console.log("Registry consumer verification complete");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await verifyRegistry(process.argv[2],process.env.NODE_AUTH_TOKEN??"");
