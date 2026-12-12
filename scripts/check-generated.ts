import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
export function assertNoDrift(status:string){
  if(status.length)throw Error("Generated plugin files differ from committed output; review and commit synchronized adapters");
}
export function checkGenerated(root:string){
  const status=execFileSync("git",["status","--porcelain=v1","--untracked-files=all","--","plugins/"],{cwd:root,encoding:"utf8"});
  assertNoDrift(status);
  const ignored=execFileSync("git",["ls-files","--others","--ignored","--exclude-standard","--","plugins/"],{cwd:root,encoding:"utf8"});
  assertNoDrift(ignored);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)checkGenerated(process.argv[2]??process.cwd());
