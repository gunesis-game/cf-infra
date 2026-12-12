import { stripTypeScriptTypes } from "node:module";
import { readFile, writeFile, mkdir, readdir, lstat, chmod, copyFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const names = ["cf-kernel","pnpm-plugin-cf-kernel"] as const;
export async function preparePackages(root:string,output:string) {
  root=resolve(root);output=resolve(output);
  const manifests=await Promise.all(names.map(async name=>JSON.parse(await readFile(join(root,"packages",name,"package.json"),"utf8"))));
  const version=manifests[0].version;
  if(!/^1\.\d+\.\d+$/.test(version)||manifests.some(m=>m.version!==version))throw new Error("Coordinated stable v1 version required");
  // Output must not exist. Never delete arbitrary caller-supplied paths.
  await mkdir(output);
  for(let i=0;i<names.length;i++){
    const name=names[i],source=join(root,"packages",name,"src"),dest=join(output,name);
    const manifest={...manifests[i],private:false,repository:{type:"git",url:"git+https://github.com/gunesis-game/cf-infra.git",directory:"packages/"+name},publishConfig:{registry:"https://npm.pkg.github.com",access:"public"}};
    await mkdir(dest);await mkdir(join(dest,"src"));
    for(const filename of (await readdir(source)).sort()){
      if(!/^[a-z0-9-]+\.ts$/.test(filename)||!(await lstat(join(source,filename))).isFile())throw new Error("Unsupported source file");
      const text=await readFile(join(source,filename),"utf8");
      const target=name==="pnpm-plugin-cf-kernel"&&filename==="pnpmfile.ts"?join(dest,"pnpmfile.mjs"):join(dest,"src",filename.replace(/\.ts$/,".js"));
      // Repository-owned source uses only ordinary quoted relative module specifiers.
      const js=stripTypeScriptTypes(text,{mode:"strip"}).replace(/(["'])(\.\.?\/[a-zA-Z0-9_./-]+)\.ts\1/g,"$1$2.js$1");
      await writeFile(target,js);
      await copyFile(join(source,filename),join(dest,"src",filename));
      if(filename==="sync.ts"||filename==="plugin-check.ts")await chmod(target,0o755);
    }
    if(name==="cf-kernel"){
      manifest.exports={".":{types:"./src/index.ts",default:"./src/index.js"},"./contract":{types:"./src/contract.ts",default:"./src/contract.js"}};
      manifest.bin={"cf-plugins-sync":"./src/sync.js","cf-plugin-check":"./src/plugin-check.js"};
    }
    await writeFile(join(dest,"package.json"),JSON.stringify(manifest,null,2)+"\n");
    await copyFile(join(root,"LICENSE"),join(dest,"LICENSE"));
  }
  return version;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(!process.argv[2])throw new Error("Output directory required");
  console.log("Prepared version "+await preparePackages(process.cwd(),process.argv[2]));
}
