import {test} from "node:test";
import assert from "node:assert/strict";
import {validateReview,collectReview} from "../report-reference-review.ts";
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";

test("review permits scoped registry package paths and preserves bytes",()=>{
  for(const url of [
    "https://npm.pkg.github.com/@gunesis-game/cf-kernel/-/cf-kernel-1.0.0.tgz",
    "https://npm.pkg.github.com/gunesis-game/@gunesis-game%2Fcf-kernel",
    "https://registry.npmjs.org/@scope/package/-/package-1.0.0.tgz"
  ]){
    const data="resolution: {tarball: '"+url+"'}\n";
    assert.equal(validateReview(Buffer.from(data)),data);
  }
});
test("review rejects sensitive URLs and credentials without echoing them",()=>{
  for(const value of [
    "https://fake:secret@npm.pkg.github.com/archive",
    "https://fake@npm.pkg.github.com/archive",
    "https://@npm.pkg.github.com/archive",
    "https://npm.pkg.github.com/archive?signature=fake",
    "https://npm.pkg.github.com/archive?",
    "https://npm.pkg.github.com/archive#fragment",
    "https://pkg-npm.githubusercontent.com/archive",
    "https://npm.pkg.github.com.evil.example/archive",
    "https://npm.pkg.github.com:444/archive",
    "http://npm.pkg.github.com/archive",
    "https://npm.pkg.github.com/archive%3Fsignature",
    "https://npm.pkg.github.com/archive%ZZ",
    "https://npm.pkg.github.com\\@evil.example/archive",
    "_authToken=fake","Authorization: Bearer fake","ghp_fake","github_pat_fake",
    "BEGIN_REVIEW fake"
  ]){
    assert.throws(()=>validateReview(Buffer.from(value)),{message:"Proposed file requires private review"});
  }
});
test("review rejects oversized and non-UTF-8 inputs",()=>{
  assert.throws(()=>validateReview(Buffer.alloc(32001,97)));
  assert.throws(()=>validateReview(Buffer.from([255])));
  assert.throws(()=>validateReview(Buffer.from("a\u001b")));
});
test("review includes workspace configuration and verifies complete batch",()=>{
  const root=mkdtempSync(join(tmpdir(),"reference-review-"));
  try{
    mkdirSync(join(root,"plugins/reference-health"),{recursive:true});
    const paths=["pnpm-lock.yaml","pnpm-workspace.yaml","plugins/.kernel-generated","plugins/index.ts","plugins/reference-health/.plugin.json","plugins/reference-health/index.ts"];
    for(const path of paths)writeFileSync(join(root,path),"review\n");
    const files=collectReview(root);
    assert.deepEqual(files.map(f=>f.path),paths);
    assert.equal(files[0].size,7);
    assert.equal(files[0].sha256,createHash("sha256").update("review\n").digest("hex"));
    writeFileSync(join(root,paths[5]),"https://evil.example/secret");
    assert.throws(()=>collectReview(root),{message:"Proposed file requires private review"});
  }finally{rmSync(root,{recursive:true,force:true});}
});
