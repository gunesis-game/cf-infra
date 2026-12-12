import {test} from "node:test";
import assert from "node:assert/strict";
import {emails,googleProvider,policyBody,setupPolicy,setupApp} from "../access.ts";
test("requires explicit email identities and existing Google",()=>{
  assert.deepEqual(emails("B@example.com,a@example.com,b@example.com"),["a@example.com","b@example.com"]);
  for(const x of ["","*","@example.com","a@example.com,"])assert.throws(()=>emails(x));
  assert.throws(()=>googleProvider([]));
  assert.throws(()=>googleProvider([{id:"x",name:"Google",type:"google"},{id:"y",name:"Google",type:"google"}]));
  assert.deepEqual(policyBody("cf-infra-users","a@example.com","g").require,[{login_method:{id:"g"}}]);
});
test("creates only a reusable policy, never an identity provider",async()=>{
  const calls:unknown[]=[];
  const api={async list<T>(path:string):Promise<T[]>{return (path==="identity_providers"?[{id:"g",name:"Google",type:"google"}]:[]) as T[];},async write<T>(method:string,path:string,body:unknown):Promise<T>{calls.push({method,path,body});return {id:"p"} as T;}};
  await setupPolicy(api,"cf-infra-users","a@example.com");
  assert.deepEqual(calls,[{method:"POST",path:"policies",body:policyBody("cf-infra-users","a@example.com","g")}]);
});
test("creates application using only Google and a reusable policy reference",async()=>{
  const calls:unknown[]=[];
  const api={async list<T>(path:string):Promise<T[]>{return (path==="identity_providers"?[{id:"g",name:"Google",type:"google"}]:path==="policies"?[{id:"p",...policyBody("cf-infra-users","a@example.com","g"),reusable:true}]:[]) as T[];},async write<T>(method:string,path:string,body:unknown):Promise<T>{calls.push({method,path,body});return {id:"a"} as T;}};
  await setupApp(api,"cf-infra-app","app.example.com","cf-infra-users");
  assert.deepEqual(calls,[{method:"POST",path:"apps",body:{name:"cf-infra-app",type:"self_hosted",domain:"app.example.com",allowed_idps:["g"],auto_redirect_to_identity:true,policies:[{id:"p",precedence:1}]}}]);
});
