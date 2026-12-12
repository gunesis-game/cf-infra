import {readFileSync,lstatSync} from "node:fs";
import {createHash,randomUUID} from "node:crypto";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";

const paths=["pnpm-lock.yaml","pnpm-workspace.yaml","plugins/.kernel-generated","plugins/index.ts","plugins/reference-health/.plugin.json","plugins/reference-health/index.ts"];
const origins=new Set(["https://npm.pkg.github.com","https://registry.npmjs.org"]);
const limit=32000;
function reject(){throw Error("Proposed file requires private review");}

export function validateReview(bytes:Buffer):string{
  if(bytes.length>limit)reject();
  const data=bytes.toString("utf8");
  if(!Buffer.from(data).equals(bytes))reject();
  if(/[\x00-\x08\x0b-\x1f\x7f]|_authToken|_auth\b|Authorization\s*:|gh[pousr]_|github_pat_|(?:BEGIN|END)_REVIEW/i.test(data))reject();
  // Inspect the URL authority separately from the scoped package path.
  for(const match of data.matchAll(/https?:\/\/[^\s"'<>{}\x60]+/gi)){
    const raw=match[0];
    let url:URL;
    try{url=new URL(raw);}catch{reject();return "";}
    const authority=raw.slice(raw.indexOf("://")+3).split("/")[0];
    if(!origins.has(url.origin)||url.username||url.password||authority.includes("@")||/[?#\\]/.test(raw))reject();
    // Disallow encoded delimiters other than the scoped package @ and slash.
    if(/%(?!40|2f)/i.test(raw))reject();
    if(/gh[pousr]_|github_pat_|_authToken/i.test(decodeURIComponent(raw)))reject();
  }
  return data;
}

export function collectReview(root:string){
  return paths.map(path=>{
    const file=join(root,path);
    const stat=lstatSync(file);
    if(!stat.isFile()||stat.size>limit)reject();
    const bytes=readFileSync(file);
    const data=validateReview(bytes);
    return {path,data,size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};
  });
}

export function reportReview(root:string){
  // Validate the entire batch before emitting any file contents.
  const files=collectReview(root);
  const token=randomUUID();
  console.log("::stop-commands::"+token);
  try{
    for(const {path,data,size,sha256} of files){
      console.log("REVIEW_BYTES "+path+" "+size+" "+sha256);
      console.log("BEGIN_REVIEW "+path+"\n"+data+"\nEND_REVIEW "+path);
    }
  }finally{console.log("::"+token+"::");}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    if(!process.argv[2])reject();
    reportReview(process.argv[2]);
  }catch{
    // Never emit exceptions containing file contents or URLs.
    console.error("Proposed file requires private review");
    process.exitCode=1;
  }
}
