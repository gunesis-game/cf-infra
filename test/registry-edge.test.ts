import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RegistryEdge } from '../src/registry-edge.ts';

const name = '@gunesis-game/demo';
const expected = Buffer.from('{"name":"@gunesis-game/demo"}');
const plan = { bytesAt: (path: string) => path === '/' + name ? expected : undefined };
const session = { registryToken: async () => 'fixture' };
const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

test('both encoded separators and the canonical path require identical private responses and anonymous denial', async () => {
  const urls: string[] = [];
  const probe = new RegistryEdge(session, async (url, init) => {
    assert.equal(init?.credentials, 'omit');
    if (init?.headers) {
      assert.equal(init.redirect, 'error');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture');
      urls.push(String(url));
      return new Response(expected, { headers });
    }
    assert.equal(url, urls.at(-1));
    assert.equal(init?.redirect, 'manual');
    return Response.redirect('https://team.cloudflareaccess.com/cdn-cgi/access/login/packages.gunesis.net');
  });
  await probe.verify(plan, name);
  assert.deepEqual(urls, ['%2f', '%2F', '/'].map(sep => 'https://packages.gunesis.net/@gunesis-game' + sep + 'demo'));
});

test('refuses anonymous hits, public caching, modified metadata and arbitrary redirects', async () => {
  const verify = (authorized: Response, anonymous: Response) =>
    new RegistryEdge(session, async (_, init) => init?.headers ? authorized : anonymous).verify(plan, name);
  const ok = () => new Response(expected, { headers });
  await assert.rejects(verify(ok(), ok()), /Anonymous/);
  await assert.rejects(verify(ok(), Response.redirect('https://example.com/login')), /Anonymous/);
  await assert.rejects(verify(new Response(expected, { headers: { ...headers, 'Cache-Control': 'public, private, no-store' } }), ok()), /private asset/);
  await assert.rejects(verify(new Response('{}', { headers }), ok()), /mismatch/);
  await assert.rejects(verify(new Response(expected.subarray(0, 5), { headers }), ok()), /Truncated/);
});

test('checks a bounded release including binary archives and rejects anonymous archive hits', async () => {
  const origin = 'https://packages.gunesis.net';
  const version = '1.0.0';
  const binary = Buffer.from([255, 0, 128]);
  const integrity = 'sha512-' + createHash('sha512').update(binary).digest('base64');
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const lock = Buffer.from('lockfileVersion: 9');
  const lockSha256 = hash(lock);
  const lockPath = '/locks/' + lockSha256 + '.yaml';
  const archive = '/tarballs/' + name + '/' + version + '.tgz';
  const launcher = '@gunesis-game/cf-infra-launcher';
  const bundle = '/tarballs/' + launcher + '/' + version + '-' + hash(binary) + '.tgz';
  const json = (data: unknown) => Buffer.from(JSON.stringify(data));
  const assets = new Map([
    ['/catalogue.json', json([{ name, version, integrity, entry: 'main.ts', lockSha256, lockPath }])],
    [lockPath, lock], [archive, binary], [bundle, binary],
    ['/launcher.json', json({ name: launcher, version, integrity, tarball: origin + bundle })],
    ['/' + name, json({ name, versions: { [version]: { name, version, dist: { integrity, tarball: origin + archive } } } })],
  ]);
  const fixture = { bytesAt: (path: string) => assets.get(path) };
  let tokens = 0;
  let leak = false;
  const requests: string[] = [];
  const edge = new RegistryEdge({ registryToken: async () => { tokens++; return 'fixture'; } }, async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, origin);
    const path = decodeURIComponent(url.pathname);
    requests.push(path);
    if (!init?.headers && !(leak && path === archive)) return new Response(null, { status: 403 });
    const type = path === lockPath ? 'application/yaml' : path.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
    return new Response(assets.get(path), { headers: { ...headers, 'Content-Type': type } });
  });
  assets.set(archive, Buffer.from('corrupt'));
  await assert.rejects(edge.verifyRelease(fixture, name), /disagrees/);
  assert.equal(tokens, 0);
  assert.equal(requests.length, 0);
  assets.set(archive, binary);
  await edge.verifyRelease(fixture, name);
  assert.equal(tokens, 8);
  assert.equal(requests.length, 16);
  for (const path of assets.keys()) assert.equal(requests.filter(value => value === path).length, path === '/' + name ? 6 : 2);
  leak = true;
  await assert.rejects(edge.verifyRelease(fixture, name), /Anonymous/);
});
