import {stripTypeScriptTypes} from "node:module";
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
  const kernelExt=(await lstat(join(kernelRoot,"index.js")).catch(()=>null))?.isFile()?".js":".ts";
  function inside(root:string,path:string){const r=relative(root,path);return r!==""&&!r.startsWith(".."+sep)&&r!==".."&&!r.startsWith(sep);}
  async function visit(root:string,path:string,namespace:string){
    const real=await realpath(path);
    if(!inside(root,real)||real!==path||!(await lstat(path)).isFile()||!(/\.(ts|js)$/.test(path)))throw Error("Unsafe module path");
    const name=namespace+relative(root,path).split(sep).join("/").replace(/\.ts$/,".js");
    if(!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.js$/.test(name))throw Error("Unsupported module name");
    if(modules.has(name))return name;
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
        target=await visit(kernelRoot,join(kernelRoot,(spec===kernel?"index":"contract")+kernelExt),"kernel/");
      }else if(/^\.\.?\/[a-zA-Z0-9_./-]+\.(?:ts|js)$/.test(spec)){
        target=await visit(root,resolve(dirname(path),spec),namespace);
      }else throw Error("Unsupported module import: "+spec);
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
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(!process.argv[2]||!process.argv[3])throw Error("Application root and new output directory required");
  await prepareWorker(process.argv[2],resolve("packages/cf-kernel/src"),process.argv[3]);
}
