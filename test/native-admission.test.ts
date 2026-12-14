import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

test('page approval cannot authorize native delivery, even before credentials are read', () => {
  const result = spawnSync(process.execPath, [
    '--experimental-vm-modules', '--experimental-import-meta-resolve', join(import.meta.dirname, '../deliver.ts'),
  ], { env: {}, encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cost admission blocked.*cf-infra-packages/);
  assert.doesNotMatch(result.stderr, /environment variable/);
});
