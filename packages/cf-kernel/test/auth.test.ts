import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccessVerifier, stripAccessCredentials } from "../src/auth.ts";

const issuer="https://example.cloudflareaccess.com", audience="test-audience";
let time=Date.UTC(2026,11,11);
const pair=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const jwk={...await crypto.subtle.exportKey("jwk",pair.publicKey),kid:"key1",alg:"RS256",use:"sig"};
const enc=(x:unknown)=>Buffer.from(JSON.stringify(x)).toString("base64url");
async function token(overrides:Record<string,unknown>={},header:Record<string,unknown>={}){
  const head=enc({alg:"RS256",kid:"key1",...header});
  const body=enc({type:"app",iss:issuer,aud:[audience],sub:"user1",email:"person@example.com",exp:Math.floor(time/1000)+3600,...overrides});
  const signature=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",pair.privateKey,new TextEncoder().encode(head+"."+body));
  return head+"."+body+"."+Buffer.from(signature).toString("base64url");
}
const req=(jwt:string)=>new Request("https://example.com/",{headers:{"Cf-Access-Jwt-Assertion":jwt}});
function verifier(serviceClients:string[]=[]){
  let calls=0;
  const v=createAccessVerifier({issuer,audience,serviceClients},{now:()=>time,fetcher:async(url)=>{
    assert.equal(url,issuer+"/cdn-cgi/access/certs");calls++;
    return Response.json({keys:[jwk]});
  }});
  return {v,calls:()=>calls};
}
test("verifies signature and freezes identity; reuses imported keys",async()=>{
  const {v,calls}=verifier();
  const t=await token({groups:["test"]});
  const result=await v.verify(req(t));
  assert.equal(result?.kind,"user");assert.ok(Object.isFrozen(result));
  if(result?.kind==="user") assert.ok(Object.isFrozen(result.groups));
  assert.ok(await v.verify(req(t)));assert.equal(calls(),1);
});
test("rejects wrong issuer, audience, algorithm, expiry, global tokens and tampering",async()=>{
  const {v}=verifier();
  for(const claims of [{iss:"https://wrong.cloudflareaccess.com"},{aud:["wrong"]},{exp:0},{nbf:Math.floor(time/1000)+60},{type:"org"},{sub:""},{email:null}]){
    assert.equal(await v.verify(req(await token(claims))),null);
  }
  assert.equal(await v.verify(req(await token({}, {alg:"none"}))),null);
  const parts=(await token()).split(".");
  parts[1]=enc({type:"app",iss:issuer,aud:[audience],sub:"attacker",email:"other@example.com",exp:Math.floor(time/1000)+3600});
  assert.equal(await v.verify(req(parts.join("."))),null);
  assert.equal(await v.verify(new Request("https://example.com/")),null);
});
test("service identities require explicit authorization",async()=>{
  const jwt=await token({sub:"",email:undefined,common_name:"client.access"});
  assert.equal(await verifier().v.verify(req(jwt)),null);
  assert.equal((await verifier(["client.access"]).v.verify(req(jwt)))?.kind,"service");
});
test("unknown key refreshes are bounded and key failures deny access",async()=>{
  const {v,calls}=verifier();
  assert.ok(await v.verify(req(await token())));
  assert.equal(await v.verify(req(await token({}, {kid:"unknown"}))),null);
  assert.equal(calls(),1);
  const broken=createAccessVerifier({issuer,audience},{fetcher:async()=>new Response("",{status:503}),now:()=>time});
  assert.equal(await broken.verify(req(await token())),null);
});
test("removes Access credentials while preserving application cookies",()=>{
  const request=new Request("https://example.com/",{headers:{"Cf-Access-Jwt-Assertion":"secret","CF-Access-Client-Secret":"secret",cookie:"a=1; CF_Authorization=secret; b=2"}});
  const result=stripAccessCredentials(request);
  assert.equal(result.headers.get("cf-access-jwt-assertion"),null);
  assert.equal(result.headers.get("cf-access-client-secret"),null);
  assert.equal(result.headers.get("cookie"),"a=1; b=2");
});
