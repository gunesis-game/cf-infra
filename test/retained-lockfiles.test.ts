import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { PortableLockfile } from '../src/portable-lockfile.ts';
import { RetainedLockfiles } from '../src/retained-lockfiles.ts';

const release = { name: '@gunesis-game/example', version: '1.0.0', integrity: 'sha512-' + 'A'.repeat(86) + '==' };
const source = "lockfileVersion: '9.0'\npackages:\n  '@gunesis-game/example@1.0.0':\n    resolution: {integrity: " + release.integrity + ", tarball: https://npm.pkg.github.com/download/example/1.0.0/archive}\n";
const converted = new PortableLockfile().convert(source, [release]);
const sha256 = createHash('sha256').update(converted).digest('hex');
test('retains a lockfile by its exact previously approved digest', () => {
  const files = new RetainedLockfiles([{ sha256, source }]).files([release]);
  assert.equal(files.get('locks/' + sha256 + '.yaml')?.toString(), converted);
});
test('rejects altered lockfiles and missing dependency approvals', () => {
  const policy = new RetainedLockfiles([{ sha256, source }]);
  assert.throws(() => policy.files([]), /Unapproved/);
  assert.throws(() => new RetainedLockfiles([{ sha256: 'b'.repeat(64), source }]).files([release]), /digest mismatch/);
  assert.throws(() => new RetainedLockfiles([{ sha256, source }, { sha256, source }]), /Invalid/);
});
