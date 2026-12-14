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
  await assert.rejects(verify(new Response(expected, { headers: { ...headers, 'Cache-Control': 'public, private, no-store' } }), ok()), /private JSON/);
  await assert.rejects(verify(new Response('{}', { headers }), ok()), /mismatch/);
  await assert.rejects(verify(new Response(expected.subarray(0, 5), { headers }), ok()), /Truncated/);
});
