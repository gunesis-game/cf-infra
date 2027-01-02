import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { PageSources } from '../../src/page-sources.ts';
import { SiteBuilder } from '../../src/site-builder.ts';
import { Computer } from './computer.ts';

const windows = process.platform === 'win32';
const name = windows ? 'bootstrap.ps1' : 'bootstrap.sh';
// Downloads pnpm and Node.js, about 80 MB, so only where that is asked for, such as in CI.
const download = process.env.CF_INFRA_TEST_DOWNLOAD === '1';

test(`${name} installs, starts and removes everything`, { timeout: 600_000, skip: !download }, async (t) => {
  const computer = await Computer.empty(t);
  await computer.publish([await computer.app()], computer.launcher, '26.15.0');
  const site = new SiteBuilder(computer.projects(computer.launcher, '26.15.0'), computer.launcher, new PageSources(join(import.meta.dirname, '../../src')).read());
  const script = join(computer.fixtures.dir({}), name);
  writeFileSync(script, (await site.build([])).get(`/${name}`)!);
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
  assert.match(first.text, /Downloading pnpm/);
  assert.match(await computer.settled((await computer.browser.open(computer.address(first.text))).text), /open\?app=demo/);
  await computer.enter();
  assert.equal((await computer.browser.open(computer.url('/notes/'))).status, 200);

  const second = await run();
  assert.equal(second.failed, false, second.text);
  assert.doesNotMatch(second.text, /Downloading/);
  assert.equal((await computer.browser.open(computer.address(second.text))).status, 200);

  // What an update that was cut off can leave behind.
  await computer.stop();
  rmSync(join(computer.project, 'node_modules', computer.launcher.name), { recursive: true });
  const repaired = await run();
  assert.equal(repaired.failed, false, repaired.text);
  assert.match(await computer.settled((await computer.browser.open(computer.address(repaired.text))).text), /open\?app=demo/);

  const wrong = await run(windows ? '-Unknown' : '--unknown');
  assert.equal(wrong.failed, true, wrong.text);

  // What an app has in its folders is not the launcher's to remove.
  const file = join(computer.home, 'folders/notebook/data/items.txt');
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
