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
  await assert.rejects(registry.identity(), /does not establish app identity/);
  assert.throws(() => new SignIn('https://example.com', 'http://127.0.0.1:4100/registry-signed-in', home, 'registry'), /Unexpected registry origin/);
  assert.equal(JSON.parse(home.read('sign-in.json')!).refresh, 'page-refresh');
});
