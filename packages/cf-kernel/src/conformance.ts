import {stripTypeScriptTypes} from "node:module";
import {posix} from "node:path";
const kernel="@gunesis-game/cf-kernel";
const forbidden=(name:string)=>name==="wrangler"||name.startsWith("@cloudflare/")||name.startsWith("cloudflare:")||name===kernel||name.startsWith(kernel+"/");
export function checkPluginManifest(manifest:Record<string,unknown>){
  for(const field of ["dependencies","optionalDependencies","peerDependencies","devDependencies"]){
    const deps=manifest[field];
    if(deps===undefined)continue;
    if(!deps||typeof deps!=="object"||Array.isArray(deps))throw Error("Invalid plugin dependency manifest");
    for(const name of Object.keys(deps)){
      if(field==="peerDependencies"&&name===kernel)continue;
      if(forbidden(name))throw Error("Forbidden plugin dependency: "+name);
    }
  }
  if(manifest.bundleDependencies||manifest.bundledDependencies)throw Error("Bundled plugin dependencies are unsupported");
}
/** Restricted static adapter syntax check, not a parser or a security sandbox.
 * Only reviewed code is eligible for import. */
export function checkAdapterSources(files:readonly {path:string;source:string}[],plugin:string){
  const names=new Set(files.map(f=>f.path));
  for(const file of files){
    const js=stripTypeScriptTypes(file.source,{mode:"strip"});
    if(/\b(?:import\s*\(|require\s*\(|eval\s*\(|new\s+Function\b)/.test(js))throw Error("Unsupported dynamic adapter code: "+file.path);
    if(/\b(?:ExecutionContext|DurableObjectNamespace|KVNamespace|process\s*\.\s*env)\b|\brequest\s*\.\s*cf\b/.test(file.source))throw Error("Forbidden platform API: "+file.path);
    for(const line of js.split("\n")){
      if(!/^\s*(?:import\b(?!\s*\.)|export\b.*\bfrom\s)/.test(line))continue;
      const match=/^\s*(?:import\s+(?:[^"'\n]*?\bfrom\s+)?|export\s+[^"'\n]*?\bfrom\s+)(["'])([^"'\n]+)\1\s*;?\s*$/.exec(line);
      if(!match)throw Error("Unsupported static adapter import: "+file.path);
      const spec=match[2];
      if(/^\.\.?\/[a-zA-Z0-9_./-]+\.ts$/.test(spec)){
        const target=posix.normalize(posix.join(posix.dirname(file.path),spec));
        if(!names.has(target))throw Error("Adapter import escapes or misses copied files: "+spec);
      }else if(spec===plugin||spec.startsWith(plugin+"/")){
        if(!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/.test(spec)||spec.split("/").some(p=>p==="."||p===".."))throw Error("Unsafe plugin self import");
      }else throw Error("Forbidden runtime adapter import: "+spec);
    }
  }
}
