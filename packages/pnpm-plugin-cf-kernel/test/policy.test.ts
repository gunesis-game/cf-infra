import { test } from "node:test";
import assert from "node:assert/strict";
import { updateConfig } from "../src/pnpmfile.ts";
test("policy overrides insecure settings", () => {
  const result = updateConfig({minimumReleaseAge:0, trustLockfile:true, trustPolicy:"off", minimumReleaseAgeExclude:["*"]});
  assert.equal(result.minimumReleaseAge, 10080);
  assert.deepEqual(result.minimumReleaseAgeExclude, ["@gunesis-game/*"]);
  assert.equal(result.trustPolicy, "no-downgrade");
  assert.equal(result.trustLockfile, false);
  assert.equal(result.strictDepBuilds, true);
});
test("preserves stricter age and rejects unrestricted builds", () => {
  assert.equal(updateConfig({minimumReleaseAge:20160}).minimumReleaseAge,20160);
  assert.throws(() => updateConfig({dangerouslyAllowAllBuilds:true}));
  assert.throws(() => updateConfig({ignorePnpmfile:true}));
});
