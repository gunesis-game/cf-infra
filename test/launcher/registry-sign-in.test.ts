import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import { SignIn } from '../../src/launcher/sign-in.ts';

test('registry sign-in does not use page credentials or establish app identity', async t => {
  const home = new HomeFolder(await mkdtemp(join(tmpdir(), 'cf-infra-oauth-')));
  t.after(() => rm(home.path, { recursive: true, force: true }));
  home.write('sign-in.json', JSON.stringify({ client: 'page', endpoint: 'https://apps.gunesis.net/token', refresh: 'page-refresh' }));
  const registry = new SignIn('https://packages.gunesis.net', 'http://127.0.0.1:4100/registry-signed-in', home, 'registry');
  await assert.rejects(registry.token(), /nobody is signed in/);
  await assert.rejects(new SignIn('https://apps.gunesis.net', 'http://127.0.0.1:4100/signed-in', home).registryToken(), /registry sign-in/);
  assert.throws(() => new SignIn('https://packages.gunesis.net', 'https://example.com', home, 'registry'), /registry callback/);
  await assert.rejects(registry.identity(), /does not establish app identity/);
  assert.throws(() => new SignIn('https://example.com', 'http://127.0.0.1:4100/registry-signed-in', home, 'registry'), /Unexpected registry origin/);
  assert.equal(JSON.parse(home.read('sign-in.json')!).refresh, 'page-refresh');
});

test('registry OAuth rejects cross-origin discovery and saved refresh destinations before sending secrets', async t => {
  const home = new HomeFolder(await mkdtemp(join(tmpdir(), 'cf-infra-oauth-')));
  t.after(() => rm(home.path, { recursive: true, force: true }));
  const origin = 'https://packages.gunesis.net';
  const callback = 'http://127.0.0.1:4100/registry-signed-in';
  const foreign = 'https://apps.gunesis.net/token';
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.equal(init.redirect, 'error');
    return Response.json({ authorization_endpoint: origin + '/authorize', token_endpoint: foreign, registration_endpoint: origin + '/register' });
  });
  home.write('registry-sign-in.json', JSON.stringify({ client: 'fixture', endpoint: foreign, refresh: 'fixture' }));
  const registry = new SignIn(origin, callback, home, 'registry');
  await assert.rejects(registry.token(), /no safe token/);
  assert.equal(calls.length, 0);
  await assert.rejects(registry.start(), /no safe token/);
  assert.deepEqual(calls, [origin + '/.well-known/oauth-authorization-server']);
});
