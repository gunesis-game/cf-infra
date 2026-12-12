#!/usr/bin/env node
import { readFile, writeFile, readdir, lstat, realpath, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join, resolve, dirname, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { assertGrantList, assertRegistration } from "./contract.ts";
import type { Plugin, GrantList } from "./contract.ts";
import {checkPluginManifest,checkAdapterSources} from "./conformance.ts";
import {checkPluginPackage} from "./plugin-check.ts";

type Manifest = {name?:string;version?:string;dependencies?:Record<string,string>;peerDependencies?:Record<string,string>;kernelPlugin?:unknown};
const kernel="@gunesis-game/cf-kernel";
const namePattern=/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const marker=".kernel-generated";
async function json<T>(path:string):Promise<T>{return JSON.parse(await readFile(path,"utf8"));}
async function exists(path:string){try{return await lstat(path);}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return null;throw e;}}
function safeName(name:string){if(!namePattern.test(name))throw new Error("Invalid dependency name");return name;}
function version(value:string){
  const m=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  if(!m || m.slice(1).some(x=>!Number.isSafeInteger(Number(x))))throw new Error("Expected stable semantic version");
  return m.slice(1).map(Number);
}
export function compatible(range:string,installed:string):boolean{
  // Initial supported peer syntax: stable exact versions and caret ranges only.
  const actual=version(installed);
  const caret=range.startsWith("^");
  const target=version(caret?range.slice(1):range);
  if(!caret)return actual.every((v,i)=>v===target[i]);
  const at=target.findIndex(v=>v!==0), boundary=at===-1?2:at;
  if(actual.slice(0,boundary+1).some((v,i)=>v!==target[i]))return false;
  for(let i=0;i<3;i++){if(actual[i]!==target[i])return actual[i]>target[i];}
  return true;
}
async function collect(dir:string,prefix=""):Promise<{path:string;data:Buffer}[]>{
  const out:{path:string;data:Buffer}[]=[];
  for(const item of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    if(!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(item.name))throw new Error("Unsafe adapter filename");
    const path=join(dir,item.name),name=prefix+item.name;
    if(item.isDirectory())out.push(...await collect(path,name+"/"));
    else if(item.isFile() && item.name.endsWith(".ts"))out.push({path:name,data:await readFile(path)});
    else throw new Error("Adapters must be regular TypeScript files or directories");
  }
  return out;
}
function hash(files:{path:string;data:Buffer}[]){
  const h=createHash("sha256");
  for(const f of files)h.update(JSON.stringify([f.path,f.data.length])).update(f.data);
  return h.digest("hex");
}
export async function syncPlugins(root:string,validate:(path:string)=>Promise<unknown> = async path=>(await import(pathToFileURL(path).href)).default){
  root=await realpath(root);
  const manifest=await json<Manifest>(join(root,"package.json"));
  const grants=await json<GrantList>(join(root,"kernel.grants.json"));
  assertGrantList(grants);
  const installed=await json<Manifest>(join(root,"node_modules",kernel,"package.json"));
  if(installed.name!==kernel || !installed.version || version(installed.version)[0]!==1)throw new Error("Kernel v1 required");
  const target=join(root,"plugins");
  const existing=await exists(target);
  if(existing && (!existing.isDirectory() || existing.isSymbolicLink()))throw new Error("Unsafe plugins directory");
  if(existing){
    const ownership=await exists(join(target,marker));
    if(!ownership?.isFile() || ownership.isSymbolicLink() || await readFile(join(target,marker),"utf8")!=="cf-kernel-v1\n")throw new Error("Refusing to replace unmanaged plugins directory");
  }
  const stage=await mkdtemp(join(root,".kernel-sync-"));
  const output=join(stage,"plugins"),backup=join(stage,"previous");
  let preserve=false;
  try{
    await mkdir(output);
    await writeFile(join(output,marker),"cf-kernel-v1\n");
    const imports:string[]=[],names:string[]=[],plugins:Plugin[]=[];
    for(const name of Object.keys(manifest.dependencies??{}).sort()){
      safeName(name);
      const dir=await realpath(join(root,"node_modules",name));
      const dep=await json<Manifest>(join(dir,"package.json"));
      if(dep.kernelPlugin===undefined)continue;
      if(dep.name!==name || !dep.version)throw new Error("Plugin package identity mismatch");
      version(dep.version);
      await checkPluginPackage(dir);
      const metadata=dep.kernelPlugin as {adapters?:unknown};
      if(!metadata || metadata.adapters!=="adapters/")throw new Error("Expected kernelPlugin.adapters = adapters/");
      if(!compatible(dep.peerDependencies?.[kernel]??"",installed.version))throw new Error("Incompatible kernel peer: "+name);
      const source=join(dir,"adapters");
      if(!(await lstat(source)).isDirectory())throw new Error("Invalid adapter directory");
      const list=await collect(source);
      if(!list.some(f=>f.path==="index.ts"))throw new Error("Missing adapter index: "+name);
      checkAdapterSources(list.map(f=>({path:f.path,source:f.data.toString("utf8")})),name);
      const dest=join(output,name);
      for(const f of list){const path=join(dest,f.path);await mkdir(dirname(path),{recursive:true});await writeFile(path,f.data);}
      await writeFile(join(dest,".plugin.json"),JSON.stringify({name,version:dep.version,checksum:hash(list)},null,2)+"\n");
      const plugin=await validate(join(dest,"index.ts"));
      const {assertPlugin}=await import("./contract.ts");
      assertPlugin(plugin,name);plugins.push(plugin);
      const id="plugin"+names.length;names.push(id);
      imports.push("import "+id+" from "+JSON.stringify("./"+name+"/index.ts")+";");
    }
    assertRegistration(plugins,grants);
    const canonical={plugins:Object.fromEntries(Object.keys(grants.plugins).sort().map(name=>[name,{mount:grants.plugins[name].mount,grants:[...grants.plugins[name].grants].sort()}]))};
    await writeFile(join(output,"index.ts"),"// Generated by plugins:sync. Do not edit.\n"+imports.join("\n")+"\nexport default { plugins: ["+names.join(", ")+ "], grants: "+JSON.stringify(canonical,null,2)+" } as const;\n");
    if(existing)await rename(target,backup);
    try{await rename(output,target);}catch(e){if(existing){try{await rename(backup,target);}catch{preserve=true;throw new Error("Restore failed; previous output retained at "+backup);}}throw e;}
  }finally{if(!preserve)await rm(stage,{recursive:true,force:true});}
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  await syncPlugins(process.cwd());
}
