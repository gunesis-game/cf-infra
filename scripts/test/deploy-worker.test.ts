import {test} from "node:test";
import assert from "node:assert/strict";
import {metadata,multipart,deploy} from "../deploy-worker.ts";
const modules=[{name:"worker.js",code:"export default {}"}];
test("metadata has only infrastructure-controlled Access bindings",()=>{
  const m=metadata("https://team.cloudflareaccess.com","aud",modules);
  assert.equal(m.main_module,"worker.js");
  assert.deepEqual(m.bindings.map(b=>b.name),["ACCESS_ISSUER","ACCESS_AUDIENCE"]);
  assert.equal(multipart(m,modules).has("worker.js"),true);
  assert.throws(()=>metadata("https://example.com","aud",modules));
  assert.throws(()=>metadata("https://team.cloudflareaccess.com","aud",[{name:"../worker.js",code:""}]));
});
test("upload is blocked before any write without existing Google integration",async()=>{
  let writes=0;
  const api={async get<T>():Promise<T>{return [] as T;},async put<T>():Promise<T>{writes++;return {} as T;},async post<T>():Promise<T>{writes++;return {} as T;}};
  await assert.rejects(deploy(api,"cf-infra-app","app.example.com","cf-infra-users",modules),/Google/);
  assert.equal(writes,0);
});
