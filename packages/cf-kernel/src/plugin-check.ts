#!/usr/bin/env node
import {readFile,readdir,lstat,realpath} from "node:fs/promises";
import {join,resolve,posix} from "node:path";
import {pathToFileURL} from "node:url";
import {checkPluginManifest,checkAdapterSources} from "./conformance.ts";
import {assertPlugin} from "./contract.ts";

type Manifest={name:string;version:string;type?:string;kernelPlugin?:{adapters?:string};peerDependencies?:Record<string,string>;dependencies?:Record<string,string>;optionalDependencies?:Record<string,string>;exports?:unknown;main?:string};
const kernel="@gunesis-game/cf-kernel";
const namePattern=/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
async function collect(root:string,extension:string,prefix=""):Promise<{path:string;source:string}[]>{
  const result:{path:string;source:string}[]=[];
  for(const entry of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    if(!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(entry.name))throw Error("Unsafe plugin source path");
    const target=join(root,entry.name),name=prefix+entry.name;
    if(entry.isDirectory())result.push(...await collect(target,extension,name+"/"));
    else if(entry.isFile()&&name.endsWith(extension))result.push({path:name,source:await readFile(target,"utf8")});
    else throw Error("Unsupported plugin source file: "+name);
  }
  return result;
}
export async function checkRuntimeGraph(root:string,manifest:Manifest,adapters:readonly {path:string;source:string}[]){
  // Initial portable package convention: flat explicit exports to ESM dist files.
  const allowed=new Set([...Object.keys(manifest.dependencies??{}),...Object.keys(manifest.optionalDependencies??{})]);
  const exports=manifest.exports;
  const entries=new Map<string,string>();
  function add(key:string,target:unknown){
    if(typeof target!=="string"||!/^\.\/dist\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.js$/.test(target))throw Error("Runtime exports must target explicit dist JavaScript files");
    entries.set(key,target.slice(2));
  }
  if(typeof exports==="string")add(".",exports);
  else if(exports!==undefined){
    if(!exports||typeof exports!=="object"||Array.isArray(exports))throw Error("Unsupported runtime exports");
    for(const [key,target] of Object.entries(exports)){
      if(key!=="."&&!/^\.\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(key))throw Error("Unsupported runtime export key");
      add(key,target);
    }
  }else if(manifest.main!==undefined)add(".",manifest.main);
  function self(spec:string){
    const key=spec===manifest.name?".":"."+spec.slice(manifest.name.length);
    const target=entries.get(key);
    if(!target)throw Error("Missing explicit plugin export: "+spec);
    return target;
  }
  const staticImports=(source:string)=>{
    if(/\b(?:import\s*\(|require\s*\(|eval\s*\(|new\s+Function\b)/.test(source))throw Error("Unsupported dynamic runtime code");
    if(/\b(?:ExecutionContext|DurableObjectNamespace|KVNamespace|process\s*\.\s*env)\b|\brequest\s*\.\s*cf\b/.test(source))throw Error("Forbidden runtime platform API");
    const specs:string[]=[];
    for(const line of source.split("\n")){
      if(!/^\s*(?:import\b(?!\s*\.)|export\b.*\bfrom\s)/.test(line))continue;
      const m=/^\s*(?:import\s+(?:[^"'\n]*?\bfrom\s+)?|export\s+[^"'\n]*?\bfrom\s+)(["'])([^"'\n]+)\1\s*;?\s*$/.exec(line);
      if(!m)throw Error("Unsupported static runtime import");
      specs.push(m[2]);
    }
    return specs;
  };
  const {stripTypeScriptTypes}=await import("node:module");
  for(const adapter of adapters)for(const spec of staticImports(stripTypeScriptTypes(adapter.source,{mode:"strip"})))if(spec===manifest.name||spec.startsWith(manifest.name+"/"))self(spec);
  if(!entries.size)return;
  const dist=join(root,"dist");
  if(!(await lstat(dist)).isDirectory())throw Error("Runtime dist directory required");
  const modules=await collect(dist,".js","dist/");
  const byName=new Map(modules.map(m=>[m.path,m.source]));
  for(const target of entries.values())if(!byName.has(target))throw Error("Missing runtime export file: "+target);
  for(const [path,source] of byName){
    for(const spec of staticImports(source)){
      if(/^\.\.?\/[A-Za-z0-9_./-]+\.js$/.test(spec)){
        if(!byName.has(posix.normalize(posix.join(posix.dirname(path),spec))))throw Error("Runtime relative import escapes or misses dist: "+spec);
      }else if(spec===manifest.name||spec.startsWith(manifest.name+"/"))self(spec);
      else{
        const dep=spec.startsWith("@")?spec.split("/").slice(0,2).join("/"):spec.split("/")[0];
        if(!namePattern.test(dep)||!allowed.has(dep)||dep===kernel||dep==="wrangler"||dep.startsWith("@cloudflare/"))throw Error("Forbidden or undeclared runtime import: "+spec);
      }
    }
  }
}
export async function checkPluginPackage(root:string,execute=false){
  root=await realpath(root);
  const manifest=JSON.parse(await readFile(join(root,"package.json"),"utf8")) as Manifest;
  if(!namePattern.test(manifest.name??"")||!/^\d+\.\d+\.\d+$/.test(manifest.version??"")||manifest.kernelPlugin?.adapters!=="adapters/"||!manifest.peerDependencies?.[kernel])throw Error("Invalid plugin package metadata");
  checkPluginManifest(manifest);
  const dir=join(root,"adapters");
  if(!(await lstat(dir)).isDirectory())throw Error("Invalid adapters directory");
  const adapters=await collect(dir,".ts");
  if(!adapters.some(a=>a.path==="index.ts"))throw Error("Missing adapter index");
  checkAdapterSources(adapters,manifest.name);
  await checkRuntimeGraph(root,manifest,adapters);
  if(execute)assertPlugin((await import(pathToFileURL(join(dir,"index.ts")).href)).default,manifest.name);
  return manifest.name;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const args=process.argv.slice(2);
  if(args.some(a=>a!=="--execute-reviewed"))throw Error("Usage: cf-plugin-check [--execute-reviewed]");
  console.log("Conformance passed: "+await checkPluginPackage(process.cwd(),args.includes("--execute-reviewed")));
}
