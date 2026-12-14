import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { LauncherInstallation } from '../../src/launcher/launcher-installation.ts';
import { SiteBuilder } from '../../src/site-builder.ts';
import { PageSources } from '../../src/page-sources.ts';
import { LauncherArchive } from '../../src/launcher-archive.ts';
import { NativeBootstrap } from '../../src/native-bootstrap.ts';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import { NativeSelection } from '../../src/launcher/native-selection.ts';

test('standalone bootstrap installs once and reuses its verified launcher', {
  skip: process.env.CF_INFRA_TEST_NATIVE !== '1', timeout: 300_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'native home '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const src = join(import.meta.dirname, '../../src');
  const archive = await new LauncherArchive(join(src, 'launcher')).pack();
  const scripts = await new NativeBootstrap(join(src, 'bootstrap')).build(archive.bytes, archive.version);
  const windows = process.platform === 'win32';
  const page = new SiteBuilder(new PageSources(src).read(), scripts).build([]);
  const name = windows ? 'bootstrap.ps1' : 'bootstrap.sh';
  assert.ok(page.get('/index.html')!.includes('href="/' + name + '"'));
  assert.deepEqual(JSON.parse(page.get('/apps.json')!), { apps: [] });
  const file = join(root, name);
  await writeFile(file, page.get('/' + name)!);
  const home = new HomeFolder(join(root, 'cf-infra'));
  const env = { ...process.env, LOCALAPPDATA: root, XDG_DATA_HOME: root, CF_INFRA_VERIFY_INSTALL: '1' };
  const run = (...args: string[]) => promisify(execFile)(windows ? 'powershell.exe' : 'sh',
    windows ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args] : [file, ...args],
    { cwd: root, env, timeout: 140_000 });
  await run();
  const pointer = home.read('native-launcher.json')!;
  assert.equal(JSON.parse(pointer).hash, createHash('sha256').update(archive.bytes).digest('hex'));
  const entry = new NativeSelection(home).entry();
  assert.ok(entry);
  await run();
  assert.equal(home.read('native-launcher.json'), pointer);
  assert.equal((await readdir(home.in('native-launchers'))).length, 1);
  assert.ok(!(await readdir(home.path)).some(name => name.startsWith('.bootstrap-')));
  assert.ok(!(await readdir(home.in('toolchain'))).some(name => name.startsWith('.pnpm-')));
  // A different gzip timestamp gives the same package a distinct archive digest.
  const bytes = Buffer.from(archive.bytes);
  bytes[4] ^= 1;
  const hash = createHash('sha256').update(bytes).digest('hex');
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const installer = new LauncherInstallation(home, home.in('toolchain', 'pnpm-12.29.0', windows ? 'pnpm.exe' : 'pnpm'));
  const update = { bytes, hash, integrity, version: archive.version };
  await assert.rejects(installer.activate({ ...update, integrity: archive.integrity }), /Invalid trusted/);
  assert.equal(home.read('native-launcher.json'), pointer);
  await installer.activate(update);
  await run();
  const selected = new NativeSelection(home).selected()!;
  assert.equal(selected.hash, hash);
  assert.notEqual(selected.entry, entry);
  assert.equal((await readdir(home.in('native-launchers'))).length, 2);
  home.write('registry-sign-in.json', '{}');
  home.write('sign-in.json', '{}');
  home.write('folders/demo/data', 'keep');
  const remove = windows ? '-Remove' : '--remove';
  await run(remove);
  await run(remove);
  assert.equal(home.read('folders/demo/data'), 'keep');
  assert.deepEqual(await readdir(home.path), ['folders']);
});
