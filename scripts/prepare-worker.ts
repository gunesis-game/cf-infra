import {stripTypeScriptTypes,isBuiltin} from "node:module";
import {createHash} from "node:crypto";
import {checkPluginPackage} from "../packages/cf-kernel/src/plugin-check.ts";
import {readFile,writeFile,mkdir,realpath,lstat} from "node:fs/promises";
import {resolve,relative,dirname,join,posix,sep} from "node:path";
import {pathToFileURL} from "node:url";

/** A deliberately restricted static module graph, not a general JS parser or bundler.
 * Runtime source must use one-line static import/export declarations with quoted specifiers.
 * Only reviewed repository sources are supported. */
const kernel="@gunesis-game/cf-kernel";
export async function prepareWorker(appRoot:string,kernelRoot:string,output:string){
  appRoot=await realpath(appRoot);kernelRoot=await realpath(kernelRoot);output=resolve(output);
  const modules=new Map<string,string>();
  const origins=new Map<string,string>();
  type Manifest={name:string;type?:string;version?:string;exports?:unknown;main?:string;dependencies?:Record<string,string>;optionalDependencies?:Record<string,string>;kernelPlugin?:unknown};
  const manifest=async(root:string):Promise<Manifest>=>JSON.parse(await readFile(join(root,"package.json"),"utf8"));
  const installed=new Map<string,Manifest>();
  async function packageImport(root:string,spec:string,from:string){
    const match=/^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/.exec(spec);
    if(!match||isBuiltin(spec)||match[1]==="wrangler"||match[1].startsWith("@cloudflare/")||match[1]===kernel)throw Error("Unsupported module import: "+spec);
    const name=match[1],key=match[2]?"."+match[2]:".";
    const owner=await manifest(root);
    let targetRoot:string;
    if(root!==appRoot&&owner.name===name)targetRoot=root;
    else{
      if(!Object.hasOwn(owner.dependencies??{},name)&&!Object.hasOwn(owner.optionalDependencies??{},name))throw Error("Undeclared module import: "+spec);
      let cursor=root;
      for(;;){
        const candidate=join(cursor,"node_modules",name);
        try{targetRoot=await realpath(candidate);break;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
        if(cursor===appRoot||dirname(cursor)===cursor)throw Error("Missing installed dependency: "+name);
        cursor=dirname(cursor);
        if(cursor!==appRoot&&!inside(appRoot,cursor))throw Error("Dependency resolution escapes application");
      }
    }
    if(!inside(appRoot,targetRoot!)||!relative(appRoot,targetRoot!).split(sep).includes("node_modules"))throw Error("Installed package escapes application");
    let m=installed.get(targetRoot!);
    if(!m){
      m=await manifest(targetRoot!);
      if(m.name!==name||m.type!=="module")throw Error("Expected matching ESM package: "+name);
      if(m.kernelPlugin!==undefined)await checkPluginPackage(targetRoot!);
      installed.set(targetRoot!,m);
    }
    if(root===appRoot){
      const parts=relative(appRoot,from).split(sep);
      const adapterName=parts[1]?.startsWith("@")?parts.slice(1,3).join("/"):parts[1];
      if(parts[0]!=="plugins"||adapterName!==name||!m.kernelPlugin)throw Error("Application package imports must originate in matching plugin adapter");
    }
    const exports=m.exports;
    const target=typeof exports==="string"&&key==="."?exports:exports&&typeof exports==="object"&&!Array.isArray(exports)?(exports as Record<string,unknown>)[key]:exports===undefined&&key==="."?m.main:undefined;
    if(typeof target!=="string"||!/^\.\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.js$/.test(target)||target.slice(2).split("/").some(p=>p==="."||p===".."||p==="node_modules"))throw Error("Unsupported explicit ESM export: "+spec);
    const id=createHash("sha256").update(relative(appRoot,targetRoot!).split(sep).join("/")).digest("hex").slice(0,24);
    return visit(targetRoot!,resolve(targetRoot!,target),"deps/"+id+"/");
  }
  const kernelExt=(await lstat(join(kernelRoot,"index.js")).catch(()=>null))?.isFile()?".js":".ts";
  function inside(root:string,path:string){const r=relative(root,path);return r!==""&&!r.startsWith(".."+sep)&&r!==".."&&!r.startsWith(sep);}
  async function visit(root:string,path:string,namespace:string){
    const real=await realpath(path);
    if(!inside(root,real)||real!==path||!(await lstat(path)).isFile()||!(/\.(ts|js)$/.test(path)))throw Error("Unsafe module path");
    const relPath=relative(root,path).split(sep).join("/");
    if(relPath.split("/").includes("node_modules")||(!namespace&&/^(kernel|deps)\//.test(relPath)))throw Error("Reserved module path");
    if((installed.has(root)||(root===kernelRoot&&kernelExt===".js"))&&!path.endsWith(".js"))throw Error("Installed runtime must be JavaScript");
    const name=namespace+relPath.split("/").map(p=>p.startsWith("@")?"scope-"+p.slice(1):p).join("/").replace(/\.ts$/,".js");
    if(!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.js$/.test(name))throw Error("Unsupported module name");
    if(modules.has(name)){if(origins.get(name)!==real)throw Error("Module name collision");return name;}
    origins.set(name,real);
    if(modules.size>=100)throw Error("Module budget exceeded");
    modules.set(name,"");
    const raw=await readFile(path,"utf8");
    const source=path.endsWith(".ts")?stripTypeScriptTypes(raw,{mode:"strip"}):raw;
    if(/\bimport\s*\(|\brequire\s*\(/.test(source))throw Error("Dynamic loading is unsupported");
    const lines=source.split("\n");
    for(let i=0;i<lines.length;i++){
      const line=lines[i];
      if(!/^\s*(?:import\b(?!\s*\.)|export\b.*\bfrom\s)/.test(line))continue;
      const match=/^(\s*(?:import\s+(?:[^"'\n]*?\bfrom\s+)?|export\s+[^"'\n]*?\bfrom\s+))(["'])([^"'\n]+)\2(\s*;?\s*)$/.exec(line);
      if(!match)throw Error("Unsupported static import declaration: "+name);
      const spec=match[3];let target:string;
      if(spec===kernel||spec===kernel+"/contract"){
        if(root!==appRoot||relative(appRoot,path).startsWith("plugins"+sep))throw Error("Forbidden runtime Kernel import");
        target=await visit(kernelRoot,join(kernelRoot,(spec===kernel?"index":"contract")+kernelExt),"kernel/");
      }else if(/^\.\.?\/[a-zA-Z0-9_@./-]+\.(?:ts|js)$/.test(spec)){
        target=await visit(root,resolve(dirname(path),spec),namespace);
      }else if(root===kernelRoot)throw Error("Unsupported module import: "+spec);
      else target=await packageImport(root,spec,path);
      let rel=posix.relative(posix.dirname(name),target);
      if(!rel.startsWith("."))rel="./"+rel;
      lines[i]=match[1]+JSON.stringify(rel)+match[4];
    }
    modules.set(name,lines.join("\n"));
    return name;
  }
  const entry=await visit(appRoot,join(appRoot,"worker.ts"),"");
  if(entry!=="worker.js")throw Error("Unexpected entrypoint");
  await mkdir(output);
  for(const [name,code] of [...modules].sort(([a],[b])=>a<b?-1:a>b?1:0)){
    const target=join(output,name);await mkdir(dirname(target),{recursive:true});await writeFile(target,code);
  }
}
// Production entrypoint: never substitute the repository source tree for an installed package.
export async function prepareInstalledWorker(appRoot:string,output:string){
  const app=await realpath(appRoot);
  const manifest=JSON.parse(await readFile(join(app,"package.json"),"utf8"));
  const version=manifest.dependencies?.[kernel];
  if(typeof version!=="string"||!/^1\.\d+\.\d+$/.test(version))throw Error("Exact installed Kernel v1 dependency required");
  if(!(await lstat(join(app,"pnpm-lock.yaml"))).isFile())throw Error("Committed application lockfile required");
  const root=await realpath(join(app,"node_modules",kernel));
  const rel=relative(app,root);
  if(!rel.startsWith("node_modules"+sep))throw Error("Installed Kernel escapes application");
  const pkg=JSON.parse(await readFile(join(root,"package.json"),"utf8"));
  if(pkg.name!==kernel||pkg.version!==version||pkg.type!=="module"||pkg.exports?.["."]?.default!=="./src/index.js"||pkg.exports?.["./contract"]?.default!=="./src/contract.js")throw Error("Installed Kernel manifest mismatch");
  const src=join(root,"src");
  if(await realpath(src).catch(()=>null)!==src||!(await lstat(join(src,"index.js")).catch(()=>null))?.isFile()||!(await lstat(join(src,"contract.js")).catch(()=>null))?.isFile())throw Error("Installed Kernel JavaScript required");
  await prepareWorker(app,src,output);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(!process.argv[2]||!process.argv[3])throw Error("Application root and new output directory required");
  await prepareInstalledWorker(process.argv[2],process.argv[3]);
}
