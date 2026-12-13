import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { SiteBuilder } from '../../src/site-builder.ts';
import { Computer } from './computer.ts';

const windows = process.platform === 'win32';
const name = windows ? 'bootstrap.ps1' : 'bootstrap.sh';
// A download of 60 to 100 MB from nodejs.org, so only where that is asked for, such as in CI.
const download = process.env.CF_INFRA_TEST_DOWNLOAD === '1';
const release = JSON.parse(readFileSync(join(import.meta.dirname, '../../src/node-release.json'), 'utf8'));

test(`${name} installs, starts and removes everything`, { timeout: 600_000 }, async (t) => {
  const computer = await Computer.empty(t);
  const node = download ? release : { ...release, version: process.versions.node };
  if (!download) computer.installNode();
  computer.publish([await computer.app()], computer.launcher, node);
  const template = readFileSync(join(import.meta.dirname, '../../src/bootstrap', name), 'utf8');
  const script = join(computer.fixtures.dir({}), name);
  writeFileSync(script, new SiteBuilder(computer.launcher, node, { [name]: template }).build([]).get(`/${name}`)!);
  const output = `${script}.txt`;
  const run = (...options: string[]): Promise<{ text: string; failed: boolean }> => new Promise((resolve) => {
    const [program, ...args] = windows ? ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script] : ['sh', script];
    const parent = dirname(computer.home);
    const env = { ...process.env, LOCALAPPDATA: parent, XDG_DATA_HOME: parent, CF_INFRA_NO_BROWSER: '1' };
    // To a file, because the launcher in the background can keep a pipe open after the script ends.
    const file = openSync(output, 'w');
    spawn(program, [...args, ...options], { env, stdio: ['ignore', file, file] }).on('exit', (code) => {
      closeSync(file);
      resolve({ text: readFileSync(output, 'utf8'), failed: code !== 0 });
    });
  });

  const first = await run();
  assert.equal(first.failed, false, first.text);
  assert.equal(first.text.includes('Downloading Node.js'), download);
  assert.match(await computer.settled((await computer.browser.open(computer.address(first.text))).text), /open\?app=demo/);
  await computer.enter();
  assert.equal((await computer.browser.open(computer.url('/notes/'))).status, 200);
  assert.equal(readFileSync(join(computer.home, 'launcher.mjs'), 'utf8'), computer.launcher);

  const second = await run();
  assert.equal(second.failed, false, second.text);
  assert.doesNotMatch(second.text, /Downloading/);
  assert.equal((await computer.browser.open(computer.address(second.text))).status, 200);

  // The host of the relay. The launcher that runs already takes notice.
  const keeps = await run(windows ? '-RelayHost' : '--relay-host');
  assert.equal(keeps.failed, false, keeps.text);
  const [, key] = /HOST_KEY=([\w-]{43})\s/.exec(keeps.text)!;
  assert.match(await computer.settled(), /This computer is the host of the relay/);
  // The same key the next time.
  const again = await run(windows ? '-RelayHost' : '--relay-host');
  assert.ok(again.text.includes(`HOST_KEY=${key}`), again.text);

  const wrong = await run(windows ? '-Unknown' : '--unknown');
  assert.equal(wrong.failed, true, wrong.text);

  // What an app has in its folders is not the launcher's to remove.
  const file = join(computer.home, 'folders/central/data/items.txt');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'of the app');
  const removed = await run(windows ? '-Remove' : '--remove');
  assert.equal(removed.failed, false, removed.text);
  assert.match(removed.text, /Everything is removed, except the folders of the apps/);
  assert.deepEqual(readdirSync(computer.home), ['folders']);
  assert.equal(readFileSync(file, 'utf8'), 'of the app');
  rmSync(join(computer.home, 'folders'), { recursive: true });
  const all = await run(windows ? '-Remove' : '--remove');
  assert.match(all.text, /Everything is removed\./);
  assert.ok(!existsSync(computer.home));
  await assert.rejects(computer.browser.send(computer.local('/')));
});
