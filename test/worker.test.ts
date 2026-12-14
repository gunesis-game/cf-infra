import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { WorkerPacker } from '../src/worker-packer.ts';
import { AccessSigner } from './access-signer.ts';
import { Fixtures } from './fixtures.ts';

/** Runs the packed Worker in Node, which resolves relative imports as Cloudflare does. */
async function start(t: TestContext) {
  const signer = new AccessSigner();
  t.mock.method(globalThis, 'fetch', signer.fetch);
  const { main, modules } = new WorkerPacker(join(import.meta.dirname, '../src')).pack();
  const dir = new Fixtures(t).dir({ 'package.json': '{"type":"module"}', ...Object.fromEntries(modules) });
  const worker = (await import(pathToFileURL(join(dir, main)).href)).default;
  const env = { ISSUER: signer.issuer, AUDIENCE: signer.audience, CHANNELS_AUDIENCE: signer.channels, PUBLISHED: '{}' };
  const ask = (token: string | undefined, path = '/identity', method = 'GET'): Promise<Response> =>
    worker.fetch(new Request(`https://apps.test${path}`, { method, headers: token === undefined ? {} : { 'cf-access-jwt-assertion': token } }), env);
  return { signer, ask, worker, env };
}

test('says who is signed in, and nothing else', async (t) => {
  const { signer, ask } = await start(t);
  const response = await ask(signer.token());
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual([response.status, await response.json()], [200, { user: 'u1', email: 'ann@example.test' }]);
  assert.equal((await ask(signer.token(), '/other')).status, 404);
  assert.equal((await ask(signer.token(), '/identity', 'POST')).status, 405);
});

test('connects a launcher to the relay, and nobody else', async (t) => {
  const { signer, worker, env, ask } = await start(t);
  assert.equal((await ask(signer.token(), '/relay')).status, 426);
  const asked: Request[] = [];
  const relay = { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => (asked.push(request), new Response('connected')) }) };
  const connect = async (path: string, headers: Record<string, string>): Promise<number> =>
    (await worker.fetch(new Request(`https://apps.test${path}`, { headers: { upgrade: 'websocket', 'x-identity': 'mallory', ...headers } }), env)).status;
  const token = { 'cf-access-jwt-assertion': signer.token() };
  // The Worker that runs now has no relay.
  assert.equal(await connect('/relay', token), 503);

  const { default: other } = await import('../src/worker/main.ts');
  const open = async (path: string, headers: Record<string, string>): Promise<number> =>
    (await other.fetch(new Request(`https://apps.test${path}`, { headers: { upgrade: 'websocket', 'x-identity': 'mallory', ...headers } }), { ...env, RELAY: relay })).status;
  assert.equal(await open('/relay', {}), 401);
  assert.equal(await open('/relay', { 'cf-access-jwt-assertion': 'a.b.c' }), 401);
  for (const origin of ['https://evil.test', 'https://apps.test', 'null']) assert.equal(await open('/relay', { ...token, origin }), 403);
  assert.equal(await open('/relay/other', token), 404);
  assert.equal(asked.length, 0);
  assert.equal(await open('/relay', token), 200);
  assert.deepEqual(asked.map(({ url }) => new URL(url).pathname), ['/relay']);
  assert.deepEqual(Object.fromEntries(asked[0].headers), { upgrade: 'websocket', 'x-share': '1', 'x-identity': encodeURIComponent('{"user":"u1","email":"ann@example.test"}') });
});

test('refuses every token that Access did not make for this address', async (t) => {
  const { signer, ask } = await start(t);
  const now = Math.floor(Date.now() / 1000);
  const good = signer.token();
  const [head, , signature] = good.split('.');
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const other = encode({ aud: [signer.audience], email: 'bob@example.test', exp: now + 60, iss: signer.issuer, type: 'app', sub: 'u2' });
  const hmac = `${encode({ alg: 'HS256', kid: 'k1' })}.${other}`;
  const refused: Record<string, string | undefined> = {
    'no token': undefined,
    'no text': '',
    'not a token': 'a.b.c',
    'an extra part': `${good}.x`,
    'someone else in a signed token': `${head}.${other}.${signature}`,
    'no signature': `${encode({ alg: 'none', kid: 'k1' })}.${other}.`,
    'another algorithm': `${hmac}.${createHmac('sha256', 'k1').update(hmac).digest('base64url')}`,
    'signed by someone else': new AccessSigner().token(),
    'another application': signer.token({ aud: ['other'] }),
    'the application of the channels': signer.token({ aud: [signer.channels] }),
    'an application as text': signer.token({ aud: signer.audience }),
    'another organisation': signer.token({ iss: 'https://other.cloudflareaccess.com' }),
    'a token for the whole organisation': signer.token({ type: 'org' }),
    expired: signer.token({ exp: now - 1 }),
    'no expiry': signer.token({ exp: undefined }),
    'not valid yet': signer.token({ nbf: now + 60 }),
    'a service token': signer.token({ sub: '', email: undefined, common_name: 'service.access' }),
    'no email': signer.token({ email: '' }),
  };
  for (const [name, token] of Object.entries(refused)) assert.equal((await ask(token)).status, 401, name);
  assert.equal((await ask(good)).status, 200);
});

test('reads the keys once, and again for a new key', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { signer, ask } = await start(t);
  for (let count = 0; count < 3; count++) assert.equal((await ask(signer.token())).status, 200);
  assert.equal(signer.asked, 1);

  signer.addKey('k2');
  // Not at once, so that made-up keys cannot cause a request each time.
  assert.equal((await ask(signer.token({}, { kid: 'k2' }))).status, 401);
  assert.equal(signer.asked, 1);
  t.mock.timers.tick(61_000);
  assert.equal((await ask(signer.token({}, { kid: 'k2' }))).status, 200);
  assert.equal(signer.asked, 2);
  t.mock.timers.tick(61 * 60_000);
  assert.equal((await ask(signer.token())).status, 200);
  assert.equal(signer.asked, 3);
});

test('never lets anyone in when the keys cannot be read', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const { signer, ask } = await start(t);
  signer.broken = true;
  assert.equal((await ask(signer.token())).status, 503);
  assert.match(String(error.mock.calls[0].arguments[0]), /could not be read: 500/);
  signer.broken = false;
  assert.equal((await ask(signer.token())).status, 200);
});
