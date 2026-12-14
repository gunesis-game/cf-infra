import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import { PnpmInstaller } from '../../src/launcher/pnpm-installer.ts';

const lock = Buffer.from("lockfileVersion: '9.0'\n");
const release = {
  name: '@gunesis-game/demo', version: '1.2.3', entry: 'src/app.js',
  integrity: 'sha512-' + createHash('sha512').update('fixture').digest('base64'),
  lockSha256: createHash('sha256').update(lock).digest('hex'),
};

test('stages frozen pnpm installs and removes the credential before activation', async t => {
  const home = new HomeFolder(await mkdtemp(join(tmpdir(), 'cf-infra-pnpm-')));
  t.after(() => rm(home.path, { recursive: true, force: true }));
  let calls = 0;
  const installer = new PnpmInstaller(home, process.execPath, async () => 'test-token', async (_program, args, cwd, env) => {
    calls++;
    assert.deepEqual(args, ['install', '--prod', '--ignore-scripts', '--ignore-pnpmfile', '--frozen-lockfile']);
    assert.equal(env.CF_INFRA_REGISTRY_TOKEN, 'test-token');
    assert.equal(await readFile(env.PNPM_CONFIG_NPMRC_AUTH_FILE!, 'utf8'), '//packages.gunesis.net/:_authToken=${CF_INFRA_REGISTRY_TOKEN}\n');
    assert.deepEqual(await readFile(join(cwd, 'pnpm-lock.yaml')), lock);
    const root = join(cwd, 'node_modules', release.name);
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: release.name, version: release.version }));
    await writeFile(join(root, release.entry), 'export class App {}');
  });
  const first = await installer.install(release, lock);
  const second = await installer.install(release, lock);
  assert.equal(calls, 2);
  assert.notEqual(first.folder, second.folder);
  assert.equal(await readFile(first.entry, 'utf8'), 'export class App {}');
  assert.equal(await readFile(second.entry, 'utf8'), 'export class App {}');
  assert.ok(!(await readdir(home.path)).some(name => name.startsWith('pnpm-auth-')));
  assert.ok(!(await readdir(home.in('pnpm-apps', 'demo'))).some(name => name.endsWith('.unfinished')));
});

test('rejects changed lockfiles before running pnpm or obtaining a token', async t => {
  const home = new HomeFolder(await mkdtemp(join(tmpdir(), 'cf-infra-pnpm-')));
  t.after(() => rm(home.path, { recursive: true, force: true }));
  const installer = new PnpmInstaller(home, process.execPath, async () => { throw new Error('unexpected token request'); }, async () => { throw new Error('unexpected install'); });
  await assert.rejects(installer.install(release, Buffer.from('wrong')), /lockfile integrity mismatch/);
});

test('failed installation leaves no staged directory or credential', async t => {
  const home = new HomeFolder(await mkdtemp(join(tmpdir(), 'cf-infra-pnpm-')));
  t.after(() => rm(home.path, { recursive: true, force: true }));
  const installer = new PnpmInstaller(home, process.execPath, async () => 'test-token', async () => { throw new Error('test-token'); });
  await assert.rejects(installer.install(release, lock), { message: 'pnpm installation failed' });
  assert.deepEqual(await readdir(home.in('pnpm-apps', 'demo')), []);
  assert.ok(!(await readdir(home.path)).some(name => name.startsWith('pnpm-auth-')));
});
