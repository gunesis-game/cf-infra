import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import { NativeSelection } from '../../src/launcher/native-selection.ts';

test('selects only an installed launcher with the matching content-addressed directory', t => {
  const home = new HomeFolder(mkdtempSync(tmpdir() + '/cf-native-'));
  t.after(() => rmSync(home.path, { recursive: true, force: true }));
  const selection = new NativeSelection(home);
  assert.equal(selection.entry(), undefined);
  const hash = 'a'.repeat(64);
  const entry = home.in('native-launchers', hash + '-fixture', 'launcher', 'bin.mjs');
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, '');
  home.write('native-launcher.json', JSON.stringify({ hash, entry }));
  assert.ok(selection.entry());
  home.write('native-launcher.json', JSON.stringify({ hash: 'b'.repeat(64), entry }));
  assert.equal(selection.entry(), undefined);
});

test('rejects a redirected launcher parent and malformed pointer files', t => {
  const home = new HomeFolder(mkdtempSync(tmpdir() + '/cf-redirect-'));
  t.after(() => rmSync(home.path, { recursive: true, force: true }));
  const selection = new NativeSelection(home);
  const hash = 'a'.repeat(64);
  const entry = home.in('elsewhere', hash + '-fixture', 'launcher', 'bin.mjs');
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, '');
  symlinkSync(home.in('elsewhere'), home.in('native-launchers'), 'junction');
  home.write('native-launcher.json', JSON.stringify({ hash, entry }));
  assert.equal(selection.selected(), undefined);
  home.remove('native-launcher.json');
  mkdirSync(home.in('native-launcher.json'));
  assert.equal(selection.selected(), undefined);
});
