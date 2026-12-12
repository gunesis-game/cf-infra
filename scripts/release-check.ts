import {readFile,lstat} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
export const packages=Object.freeze(["cf-kernel","pnpm-plugin-cf-kernel"]);
export async function checkRelease(root:string,version:string){
  if(!/^1\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))throw Error("Expected stable contract v1 release");
  for(const name of packages){
    const m=JSON.parse(await readFile(join(root,name,"package.json"),"utf8"));
    if(m.name!=="@gunesis-game/"+name||m.version!==version||m.private!==false||m.type!=="module"||m.publishConfig?.registry!=="https://npm.pkg.github.com"||m.publishConfig?.access!=="public")throw Error("Invalid release manifest: "+name);
    if(m.scripts||m.dependencies||m.optionalDependencies)throw Error("Unexpected release dependencies or scripts: "+name);
    if(name==="cf-kernel"&&(m.bin?.["cf-plugins-sync"]!=="./src/sync.js"||m.bin?.["cf-plugin-check"]!=="./src/plugin-check.js"||m.exports?.["."]?.default!=="./src/index.js"||m.exports?.["./contract"]?.default!=="./src/contract.js"))throw Error("Kernel exports mismatch");
    const required=name==="cf-kernel"?["src/index.js","src/contract.js","src/sync.js","src/plugin-check.js"]:["pnpmfile.mjs"];
    for(const file of [...required,"LICENSE"]){
      const target=join(root,name,file);
      if(!(await lstat(target)).isFile()||!(await readFile(target)).length)throw Error("Missing or invalid release file: "+name+"/"+file);
    }
    if(name==="cf-kernel")for(const file of ["src/sync.js","src/plugin-check.js"]){
      if(!(await readFile(join(root,name,file),"utf8")).startsWith("#!/usr/bin/env node\n"))throw Error("Invalid executable header");
    }
  }
}
export function checkRegistryPair(statuses:number[]){
  if(statuses.length!==2||statuses.some(s=>s!==404))throw Error("Release blocked: versions already exist, partial release, or registry unavailable; review before retrying");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await checkRelease(process.argv[2],process.argv[3]);
