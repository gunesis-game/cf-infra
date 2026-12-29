import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ProgramList } from '../../src/launcher/watch/program-list.ts';
import { Fixtures } from '../fixtures.ts';

test('a program is on the list by where it is, and not by its name', (t) => {
  const dir = new Fixtures(t).dir({ 'place/.keep': '' });
  const place = join(dir, 'place');
  for (const [path, yes, no] of [
    ['a.exe', ['a.exe'], ['b.exe', 'x/a.exe', '../a.exe', '../place-2/a.exe', 'axexe']],
    ['', ['a.exe', 'x/y/a.exe'], ['../a.exe', '.']],
    ['bin/', ['bin/a.exe', 'bin/x/a.exe'], ['a.exe', 'bin', 'bin2/a.exe', 'x/bin/a.exe']],
    ['*/a-*.exe', ['x/a-1.exe', 'y/a-.exe'], ['a-1.exe', 'x/y/a-1.exe', 'x/b-1.exe']],
  ] as [string, string[], string[]][]) {
    const list = new ProgramList([{ dir: place, path }], false);
    for (const name of yes) assert.ok(list.has(join(place, name)), `${path}: ${name}`);
    for (const name of no) assert.ok(!list.has(join(place, name)), `${path}: ${name}`);
  }
  assert.ok(!new ProgramList([], true).has(join(place, 'a.exe')));
});

test('follows the links of pnpm, also for a program that is gone already, and ignores case if it has to', (t) => {
  const dir = new Fixtures(t).dir({ 'store/a.exe': '' });
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(join(dir, 'store'), join(dir, 'node_modules/tool'), 'junction');
  const place = { dir: join(dir, 'node_modules/tool'), path: 'A.exe' };
  assert.ok(new ProgramList([place], true).has(join(dir, 'store/a.exe')));
  assert.ok(!new ProgramList([place], false).has(join(dir, 'store/a.exe')));
  assert.ok(new ProgramList([{ dir: join(dir, 'store'), path: 'x/gone.exe' }], false).has(join(dir, 'node_modules/tool/x/gone.exe')));
});
