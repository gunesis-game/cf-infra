import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { PortableLockfile } from '../src/portable-lockfile.ts';

const release = { name: '@gunesis-game/demo', version: '1.0.0', integrity: 'sha512-' + createHash('sha512').update('archive').digest('base64') };
const source = "lockfileVersion: '9.0'\n\npackages:\n\n  '@gunesis-game/demo@1.0.0':\n    resolution: {integrity: " + release.integrity + ", tarball: https://npm.pkg.github.com/download/demo/1}\n\nsnapshots:\n\n  '@gunesis-game/demo@1.0.0': {}\n";
test('relocates only exact approved tarball resolutions', () => {
  assert.equal(new PortableLockfile().convert(source, [release]), source.replace('https://npm.pkg.github.com/download/demo/1', 'https://packages.gunesis.net/tarballs/@gunesis-game/demo/1.0.0.tgz'));
});
test('rejects unknown scoped releases and mismatched integrity', () => {
  assert.throws(() => new PortableLockfile().convert(source, []), /Unapproved/);
  assert.throws(() => new PortableLockfile().convert(source, [{ ...release, integrity: 'wrong' }]), /mismatched/);
});
test('rejects unsupported upstream references and credential URLs', () => {
  assert.throws(() => new PortableLockfile().convert(source + 'other: https://npm.pkg.github.com/private\n', [release]), /Unexpected upstream/);
  assert.throws(() => new PortableLockfile().convert(source.replace('/download/demo/1', '/download/demo/1?token=secret'), [release]), /Unexpected upstream tarball/);
});
