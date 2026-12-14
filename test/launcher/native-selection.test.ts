import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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
