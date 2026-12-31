import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Fixtures } from '../fixtures.ts';

const skip = process.platform !== 'win32';
const script = join(import.meta.dirname, '../../src/bootstrap/bootstrap.ps1');

/** Runs the script in Windows PowerShell, for the user with this folder. */
const remove = (parent: string): Promise<{ text: string; failed: boolean }> => new Promise((resolve) => {
  execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Remove'], { env: { ...process.env, LOCALAPPDATA: parent } }, (error, stdout, stderr) => resolve({ text: stdout + stderr, failed: error !== null }));
});

const write = (file: string, text = ''): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

test('bootstrap.ps1 removes paths of more than 259 characters, and not what a junction leads to', { skip }, async (t) => {
  // With characters that mean something to cmd.
  const parent = join(new Fixtures(t).dir({}), 'a & b');
  const home = join(parent, 'cf-infra');
  const long = join(home, 'projects/first/node_modules', 'x'.repeat(120), 'y'.repeat(120), 'file.txt');
  assert.ok(long.length > 259);
  write(long);
  const readOnly = join(home, 'store/read-only.txt');
  write(readOnly);
  chmodSync(readOnly, 0o444);
  write(join(home, 'sign-in.json'));
  const outside = join(parent, 'outside/file.txt');
  write(outside, 'stays');
  symlinkSync(dirname(outside), join(dirname(long), 'link'), 'junction');
  const ofApp = join(home, 'folders/notebook/data/items.txt');
  write(ofApp, 'of the app');

  const { text, failed } = await remove(parent);
  assert.equal(failed, false, text);
  assert.match(text, /Everything is removed, except the folders of the apps/);
  assert.deepEqual(readdirSync(home), ['folders']);
  assert.equal(readFileSync(ofApp, 'utf8'), 'of the app');
  assert.equal(readFileSync(outside, 'utf8'), 'stays');
});

test('bootstrap.ps1 can remove the rest after it stopped halfway', { skip }, async (t) => {
  // Before the folder is removed, because Windows keeps it while the program works in it.
  let end = async (): Promise<void> => {};
  t.after(() => end());
  const parent = new Fixtures(t).dir({});
  const home = join(parent, 'cf-infra');
  const modules = join(home, 'projects/first/node_modules');
  write(join(home, 'current'), 'first');
  write(join(modules, '@gunesis-game/cf-infra-launcher/launcher/start.mjs'));
  mkdirSync(join(modules, '.bin'));
  try {
    linkSync(process.execPath, join(modules, '.bin/node.exe'));
  } catch {
    copyFileSync(process.execPath, join(modules, '.bin/node.exe'));
  }
  // Windows does not remove the folder that a program works in.
  const used = join(home, 'projects/used');
  mkdirSync(used);
  const program = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: used, stdio: 'ignore' });
  const ended = new Promise((resolve) => program.on('exit', resolve));
  end = async () => {
    program.kill();
    await ended;
  };

  const first = await remove(parent);
  assert.equal(first.failed, true, first.text);
  assert.match(first.text, /could not remove/);
  assert.ok(existsSync(used));
  assert.ok(!existsSync(modules));

  await end();
  const second = await remove(parent);
  assert.equal(second.failed, false, second.text);
  assert.match(second.text, /Everything is removed\./);
  assert.ok(!existsSync(home));
});
