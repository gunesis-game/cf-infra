import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
type Result={code:number|null;output:string};
export function isAgeRejection(result:Result){
 return result.code!==0&&result.code!==null&&/minimumReleaseAge|minimum.release.age|release.age|published too recently|published after|published within/i.test(result.output)&&/cf-policy-age-probe/.test(result.output);
}
function run(root:string,args:string[]):Promise<Result>{
 return new Promise((resolve,reject)=>{
  const p=spawn("pnpm",args,{cwd:root,env:{...process.env,CI:"true"},stdio:["ignore","pipe","pipe"]});
  let output="";
  for(const stream of [p.stdout,p.stderr])stream.on("data",chunk=>{if(output.length<100000)output+=String(chunk).slice(0,100000-output.length);});
  const timeout=setTimeout(()=>p.kill("SIGKILL"),60000);
  p.on("error",e=>{clearTimeout(timeout);reject(e);});
  p.on("close",code=>{clearTimeout(timeout);resolve({code,output});});
 });
}
export async function verifyPolicyBehavior(root:string){
 const workspace=join(root,"pnpm-workspace.yaml"),manifest=join(root,"package.json"),rc=join(root,".npmrc"),lock=join(root,"pnpm-lock.yaml");
 const originals=await Promise.all([workspace,manifest,rc,lock].map(p=>readFile(p,"utf8")));
 let requests=0;
 // Synthetic package metadata only. No external fixture publication or downloaded executable.
 const name="cf-policy-age-probe",version="1.0.0",published=new Date(Date.now()-3*86400000).toISOString();
 const server=createServer((req,res)=>{
  if(req.headers.authorization||req.headers.cookie){res.writeHead(403).end();return;}
  if(req.method!=="GET"||req.url!=="/"+name){res.writeHead(404).end();return;}
  requests++;
  const base="http://127.0.0.1:"+((server.address() as {port:number}).port);
  res.setHeader("Content-Type","application/json");
  res.end(JSON.stringify({name,"dist-tags":{latest:version},versions:{[version]:{name,version,dist:{tarball:base+"/unused.tgz",integrity:"sha512-"+Buffer.alloc(64,1).toString("base64")}}},time:{created:published,modified:published,[version]:published}}));
 });
 try{
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const address=server.address() as {port:number};
  await writeFile(rc,"registry=http://127.0.0.1:"+address.port+"/\n@gunesis-game:registry=https://npm.pkg.github.com/gunesis-game/\n");
  // The synthetic dependency is older than the normal one-day default, but
  // younger than the installed hook's seven-day threshold.
  const m=JSON.parse(originals[1]);m.dependencies={...m.dependencies,[name]:version};
  await writeFile(manifest,JSON.stringify(m));
  const result=await run(root,["install","--lockfile-only","--ignore-scripts","--no-frozen-lockfile"]);
  if(requests===0||!isAgeRejection(result))throw Error("Installed policy did not demonstrate the seven-day release-age restriction (exit "+result.code+", metadata requests "+requests+")");
  console.log("Installed policy rejected a three-day-old external dependency");
 }finally{
  await Promise.all([workspace,manifest,rc,lock].map((p,i)=>writeFile(p,originals[i])));
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
 }
 // A separate hook-specific sentinel establishes actual updateConfig execution,
 // not merely a release-age setting inherited from elsewhere.
 try{
  await writeFile(workspace,originals[0]+"\ndangerouslyAllowAllBuilds: true\n");
  const rejected=await run(root,["install","--lockfile-only","--ignore-scripts","--frozen-lockfile"]);
  if(rejected.code===0||rejected.code===null||!rejected.output.includes("Unrestricted dependency builds are forbidden"))throw Error("Installed policy hook activation not demonstrated");
  console.log("Installed policy rejected unrestricted dependency builds");
 }finally{
  await Promise.all([workspace,manifest,rc,lock].map((p,i)=>writeFile(p,originals[i])));
 }
}
