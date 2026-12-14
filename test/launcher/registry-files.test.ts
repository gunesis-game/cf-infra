import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { RegistryFiles } from '../../src/launcher/registry-files.ts';
import { RegistryAppInstaller } from '../../src/launcher/registry-app-installer.ts';

const lock = Buffer.from('test lock');
const hash = createHash('sha256').update(lock).digest('hex');
const release = { name: '@gunesis-game/demo', version: '1.0.0', entry: 'src/app.js', integrity: 'sha512-' + createHash('sha512').update('archive').digest('base64'), lockSha256: hash, lockPath: '/locks/' + hash + '.yaml' };
test('registry reads use the registry token and verify the lockfile', async () => {
  const calls: string[] = [];
  const files = new RegistryFiles({ token: async () => 'registry-token' }, (async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer registry-token');
    assert.equal(init.redirect, 'error');
    return url.endsWith('/catalogue.json') ? Response.json([release]) : new Response(lock);
  }) as typeof fetch);
  assert.deepEqual(await files.catalogue(), [release]);
  assert.deepEqual(await files.lockfile(release), lock);
  assert.deepEqual(calls, ['https://packages.gunesis.net/catalogue.json', 'https://packages.gunesis.net' + release.lockPath]);
  await assert.rejects(files.lockfile({ ...release, lockPath: '//example.com/secret' }), /Invalid lockfile path/);
});
test('rejects corrupted lockfiles and invalid catalogue entries', async () => {
  const files = new RegistryFiles({ token: async () => 'token' }, (async (url: string) => url.endsWith('/catalogue.json') ? Response.json([{ ...release, lockPath: '/wrong' }]) : new Response('corrupt')) as typeof fetch);
  await assert.rejects(files.catalogue(), /Invalid registry release/);
  await assert.rejects(files.lockfile(release), /integrity mismatch/);
});
test('native installer preserves existing app wiring and refuses mismatched releases', async () => {
  const app = { name: 'demo', package: release.name, version: release.version, file: '/legacy', sha256: '0'.repeat(64), pathUrl: 'http://demo.localhost:4100/', wiring: { takes: [], stateful: [], hydration: [] } };
  let calls = 0;
  const installer = new RegistryAppInstaller({ catalogue: async () => [release], lockfile: async () => lock }, { install: async (selected, bytes) => {
    calls++;
    assert.deepEqual(selected, release);
    assert.deepEqual(bytes, lock);
    return { folder: '/installed', entry: '/installed/app.js' };
  } }, { of: () => ({ data: '/data' }) });
  assert.deepEqual(await installer.install(app, release), { ...app, folder: '/installed', entry: '/installed/app.js', folders: { data: '/data' } });
  assert.deepEqual(await installer.install(app), { ...app, folder: '/installed', entry: '/installed/app.js', folders: { data: '/data' } });
  await assert.rejects(installer.install(app, { ...release, version: '2.0.0' }), /differs/);
  assert.equal(calls, 1);
});
