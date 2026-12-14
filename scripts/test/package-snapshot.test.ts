import { RegistryAssetPlan } from '../../src/registry-asset-plan.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { snapshot } from '../package-snapshot.ts';

const name = '@gunesis-game/demo';
const bytes = Buffer.from('fixture archive');
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const release = { name, version: '1.0.0', integrity, entry: 'src/app.js' };
const origin = 'https://packages.gunesis.net';
const upstream = 'https://npm.pkg.github.com';
const tarball = upstream + '/download/demo/1';
const metadata = { name, 'dist-tags': { latest: '2.0.0' }, versions: {
  '1.0.0': { name, version: '1.0.0', dist: { integrity, tarball }, dependencies: { public: '1.0.0' }, _private: 'not exported' },
  '2.0.0': { name, version: '2.0.0', dist: { integrity, tarball: upstream + '/unapproved' } },
} };

test('exports only approved versions, original bytes and consumer metadata', async t => {
  const root = await mkdtemp(join(tmpdir(), 'registry-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls: string[] = [];
  const fake = (async (input: string, init: RequestInit) => {
    calls.push(input);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-token');
    assert.equal(init.redirect, input === tarball ? 'manual' : 'error');
    return input === tarball ? new Response(bytes) : Response.json(metadata);
  }) as typeof fetch;
  const output = join(root, 'assets');
  await snapshot([release], origin, output, 'test-token', fake);
  const doc = JSON.parse(await readFile(join(output, name), 'utf8'));
  assert.deepEqual(Object.keys(doc.versions), ['1.0.0']);
  assert.deepEqual(doc['dist-tags'], { latest: '1.0.0' });
  assert.equal(doc.versions['1.0.0']._private, undefined);
  assert.deepEqual(doc.versions['1.0.0'].dependencies, { public: '1.0.0' });
  assert.equal(doc.versions['1.0.0'].dist.tarball, origin + '/tarballs/' + name + '/1.0.0.tgz');
  assert.deepEqual(await readFile(join(output, 'tarballs', name, '1.0.0.tgz')), bytes);
  assert.deepEqual(JSON.parse(await readFile(join(output, 'catalogue.json'), 'utf8')), [release]);
  assert.deepEqual(calls, [upstream + '/@gunesis-game%2fdemo', tarball]);
});

test('rejects archive mismatch and leaves no partial snapshot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'registry-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fake = (async (input: string) => input === tarball ? new Response('wrong') : Response.json(metadata)) as typeof fetch;
  await assert.rejects(snapshot([release], origin, join(root, 'assets'), 'test-token', fake), /integrity mismatch/);
  assert.deepEqual(await readdir(root), []);
});

test('never sends the upstream token to a different origin', async t => {
  const root = await mkdtemp(join(tmpdir(), 'registry-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let calls = 0;
  const fake = (async () => {
    calls++;
    const doc = structuredClone(metadata);
    doc.versions['1.0.0'].dist.tarball = 'https://example.com/archive';
    return Response.json(doc);
  }) as typeof fetch;
  await assert.rejects(snapshot([release], origin, join(root, 'assets'), 'test-token', fake), /Unexpected upstream origin/);
  assert.equal(calls, 1);
  assert.deepEqual(await readdir(root), []);
});

for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
  test('rejects unapproved scoped ' + field, async t => {
    const root = await mkdtemp(join(tmpdir(), 'registry-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const fake = (async (input: string) => {
      if (input === tarball) return new Response(bytes);
      const doc = structuredClone(metadata);
      Object.assign(doc.versions['1.0.0'], { [field]: { '@gunesis-game/private-lib': '^1.0.0' } });
      return Response.json(doc);
    }) as typeof fetch;
    await assert.rejects(snapshot([release], origin, join(root, 'assets'), 'test-token', fake), /unapproved scoped dependency/);
    assert.deepEqual(await readdir(root), []);
  });
}

test('the native launcher can read the planned catalogue, lockfile and identical launcher archive', async t => {
  const root = await mkdtemp(join(tmpdir(), 'registry-integration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'assets');
  const fake = (async (url: string) => url === tarball ? new Response(bytes) : Response.json(metadata)) as typeof fetch;
  const lock = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      '${name}':
        specifier: 1.0.0
        version: 1.0.0

packages:

  '${name}@1.0.0':
    resolution: {integrity: ${integrity}, tarball: ${tarball}}

snapshots:

  '${name}@1.0.0': {}
`;
  const launcher = { bytes, integrity, version: '0.1.0' };
  const build = (source: string) => snapshot([release], origin, output, 'test-token', fake, [], new Map([[name, source]]), launcher);
  await assert.rejects(build(lock.replace('specifier: 1', 'specifier: 2')), /importer/);
  await assert.rejects(build(lock.replace('    resolution:', '    skipped:')), /Unsupported upstream/);
  await build(lock);
  const assets = new RegistryAssetPlan();
  await assets.read(output);
  await assets.verify([release], bytes);
  await assert.rejects(assets.verify([release], Buffer.from('different')), /launchers differ/);
  await assert.rejects(assets.verify([{ ...release, entry: 'other.js' }], bytes), /Catalogue differs/);
});

test('one GitHub archive redirect strips credentials and rejects other destinations', async t => {
  const root = await mkdtemp(join(tmpdir(), 'registry-redirect-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signed = 'https://pkg-npm.githubusercontent.com/archive?signature=fixture';
  let destination = 'https://pkg-npm.githubusercontent.com.example.org/archive';
  let downloads = 0;
  const fake = (async (url: string, init: RequestInit) => {
    if (url === tarball) return Response.redirect(destination);
    if (url.startsWith(upstream + '/')) return Response.json(metadata);
    assert.equal(url, signed);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(new Headers(init.headers).has('authorization'), false);
    downloads++;
    return new Response(bytes);
  }) as typeof fetch;
  const build = () => snapshot([release], origin, join(root, 'assets'), 'test-token', fake);
  await assert.rejects(build(), /Unexpected archive redirect/);
  assert.equal(downloads, 0);
  destination = signed;
  await build();
  assert.equal(downloads, 1);
});
