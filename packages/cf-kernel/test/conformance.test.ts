import {test} from "node:test";
import assert from "node:assert/strict";
import {checkPluginManifest,checkAdapterSources} from "../src/conformance.ts";
const kernel="@gunesis-game/cf-kernel";
test("manifest permits contract peer and ordinary dependencies but refuses platform dependencies",()=>{
  assert.doesNotThrow(()=>checkPluginManifest({peerDependencies:{[kernel]:"^1.0.0"},dependencies:{example:"1.0.0"}}));
  for(const field of ["dependencies","devDependencies","optionalDependencies","peerDependencies"]){
    for(const name of ["wrangler","@cloudflare/workers-types"])assert.throws(()=>checkPluginManifest({[field]:{[name]:"1.0.0"}}),/Forbidden/);
  }
  assert.throws(()=>checkPluginManifest({dependencies:{[kernel]:"1.0.0"}}),/Forbidden/);
});
const check=(source:string)=>checkAdapterSources([{path:"index.ts",source},{path:"helper.ts",source:"export const x=1;"}],"@gunesis-game/example");
test("adapter imports permit copied relative files, contract types and own package",()=>{
  assert.doesNotThrow(()=>check('import type { Plugin } from "@gunesis-game/cf-kernel/contract";\nimport { x } from "./helper.ts";\nimport { run } from "@gunesis-game/example/runtime";'));
});
test("adapter rejects forbidden imports and unsupported loading",()=>{
  for(const source of ['import { env } from "cloudflare:workers";','import { readFile } from "node:fs";','import { createApp } from "@gunesis-game/cf-kernel";','import x from "../outside.ts";','import x from "other-package";','const x=import("node:fs");','const x=request.cf;'])assert.throws(()=>check(source));
});
