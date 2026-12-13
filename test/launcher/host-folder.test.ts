import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import { HostFolder } from '../../src/launcher/host-folder.ts';
import { Fixtures } from '../fixtures.ts';

function create(t: TestContext): { root: string; host: HostFolder } {
  const root = new Fixtures(t).dir({});
  const host = new HostFolder(new HomeFolder(join(root, 'cf-infra')));
  host.create();
  return { root, host };
}

test('gives every need a folder of its own, the same one every time', (t) => {
  const { root, host } = create(t);
  const names = ['data', 'Data', 'DATA', 'con', 'größe', '$', '__proto__'];
  const folders = host.folders(names);
  assert.deepEqual(Object.keys(folders), names);
  assert.equal(folders.data, join(root, 'cf-infra-data', 'data'));
  assert.equal(new Set(Object.values(folders).map((folder) => folder.toLowerCase())).size, names.length);
  assert.ok(Object.values(folders).every((folder) => existsSync(folder)));
  const key = host.publicKey();
  host.create();
  assert.deepEqual([host.folders(names), host.publicKey()], [folders, key]);
});

test('puts a folder where the owner wants it, but not at the launcher\'s own files', (t) => {
  const { root, host } = create(t);
  host.place(`backup=${join(root, 'a=b')}`);
  host.place(`other=${join(root, 'cf-infra-database')}`);
  assert.deepEqual(host.placed(), { backup: join(root, 'a=b'), other: join(root, 'cf-infra-database') });
  assert.deepEqual(host.folders(['data', 'backup']), { data: join(root, 'cf-infra-data', 'data'), backup: join(root, 'a=b') });
  for (const path of [root, 'cf-infra', 'cf-infra-data', 'cf-infra/node', 'cf-infra-data/x']) assert.throws(() => host.place(`data=${path === root ? root : join(root, path)}`), /files of its own/);
  for (const choice of ['', 'data', 'data=', '=x']) assert.throws(() => host.place(choice), /name=path/);
});
