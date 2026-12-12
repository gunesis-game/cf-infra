import {execFileSync} from "node:child_process";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {packages} from "./release-check.ts";
export function verifyCandidate(meta:unknown,name:string,version:string){
  const m=meta as {name?:string;visibility?:string;["dist-tags"]?:Record<string,string>;versions?:Record<string,{version?:string;dist?:{integrity?:string}} >};
  if(m.name!=="@gunesis-game/"+name||m["dist-tags"]?.candidate!==version||m.versions?.[version]?.version!==version||!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(m.versions[version].dist?.integrity??""))throw Error("Invalid candidate metadata: "+name);
}
export async function verifyRegistry(version:string,token:string){
  if(!/^1\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)||!token)throw Error("Exact v1 version and read token required");
  const headers={Authorization:"Bearer "+token};
  for(const name of packages){
    const response=await fetch("https://api.github.com/orgs/gunesis-game/packages/npm/"+name,{headers:{...headers,Accept:"application/vnd.github+json"},redirect:"error"});
    if(!response.ok)throw Error("Package visibility check failed: "+name+" ("+response.status+")");
    const p=await response.json();
    if(p.visibility!=="public"||p.repository?.full_name!=="gunesis-game/cf-infra")throw Error("Package must be public and linked to cf-infra: "+name);
    const meta=await fetch("https://npm.pkg.github.com/@gunesis-game%2f"+name,{headers,redirect:"error"});
    if(!meta.ok)throw Error("Registry metadata unavailable: "+name);
    verifyCandidate(await meta.json(),name,version);
  }
  const root=await mkdtemp(join(tmpdir(),"registry-consumer-"));
  try{
    await writeFile(join(root,"package.json"),JSON.stringify({name:"registry-consumer",private:true,type:"module",scripts:{"plugins:sync":"cf-plugins-sync"}}));
    await writeFile(join(root,".npmrc"),"registry=https://npm.pkg.github.com/gunesis-game/\n");
    const pnpm=(args:string[])=>execFileSync("pnpm",args,{cwd:root,encoding:"utf8",stdio:["ignore","pipe","pipe"],env:{...process.env,CI:"true"}});
    if(pnpm(["--version"]).trim()!=="12.29.0")throw Error("Pinned pnpm required");
    pnpm(["add","--config","@gunesis-game/pnpm-plugin-cf-kernel@"+version]);
    const config=await readFile(join(root,"pnpm-workspace.yaml"),"utf8");
    if(!config.includes("configDependencies")||!config.includes("@gunesis-game/pnpm-plugin-cf-kernel")||!config.includes(version)||!config.includes("sha512-"))throw Error("Missing pinned configuration dependency integrity");
    pnpm(["add","--save-exact","--ignore-scripts","@gunesis-game/cf-kernel@"+version]);
    pnpm(["install","--frozen-lockfile","--ignore-scripts"]);
    const effective=pnpm(["config","get","minimumReleaseAge"]).trim();
    if(effective!=="10080")throw Error("Effective policy not confirmed by pnpm");
    await writeFile(join(root,"kernel.grants.json"),'{"plugins":{}}');
    pnpm(["run","plugins:sync"]);
    const registration=await import(pathToFileURL(join(root,"plugins/index.ts")).href);
    if(registration.default.plugins.length!==0)throw Error("Unexpected plugin registration");
    const kernel=await import(pathToFileURL(join(root,"node_modules/@gunesis-game/cf-kernel/src/index.js")).href);
    if(typeof kernel.createApp!=="function")throw Error("Kernel runtime unavailable");
  }finally{await rm(root,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await verifyRegistry(process.argv[2],process.env.NODE_AUTH_TOKEN??"");
