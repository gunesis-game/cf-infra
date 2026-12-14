import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RetainedReleases } from '../src/retained-releases.ts';
const old = { name: '@gunesis-game/example', version: '1.0.0', integrity: 'sha512-' + 'A'.repeat(86) + '==' };
const next = { ...old, version: '2.0.0' };
test('retention preserves exact old versions without duplicates', () => {
  assert.deepEqual(new RetainedReleases([old]).merge([next, old]), [old, next]);
  assert.deepEqual(new RetainedReleases([old]).merge([next]), [old, next]);
});
test('retention rejects changed integrity and unapproved scope', () => {
  assert.throws(() => new RetainedReleases([old]).merge([{ ...old, integrity: 'different' }]), /integrity changed/);
  assert.throws(() => new RetainedReleases([{ ...old, name: '@other/example' }]), /Invalid/);
  assert.throws(() => new RetainedReleases([old, old]), /Duplicate/);
});
