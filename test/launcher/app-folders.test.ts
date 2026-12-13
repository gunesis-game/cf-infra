import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { AppFolders } from '../../src/launcher/app-folders.ts';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import type { ListedApp } from '../../src/launcher/listed-app.ts';
import { Fixtures } from '../fixtures.ts';

function create(t: TestContext): { root: string; folders: AppFolders } {
  const root = new Fixtures(t).dir({});
  return { root, folders: new AppFolders(new HomeFolder(join(root, 'cf-infra-data')), new HomeFolder(join(root, 'cf-infra'))) };
}

/** An app that asks for folders with these names. */
const app = (name: string, needs?: string[]): ListedApp => ({ name, wiring: { stateStore: needs && { name: 'Files', needs: needs.map((need) => ({ name: need })) } } }) as ListedApp;

test('gives every app folders of its own, the same ones every time', (t) => {
  const { root, folders } = create(t);
  const names = ['data', 'Data', 'DATA', 'con', 'größe', '$'];
  const given = folders.of(app('one', names));
  assert.deepEqual(Object.keys(given), names);
  assert.equal(given.data, join(root, 'cf-infra-data', 'one', 'data'));
  assert.equal(new Set(Object.values(given).map((folder) => folder.toLowerCase())).size, names.length);
  assert.ok(Object.values(given).every((folder) => existsSync(folder)));
  assert.deepEqual(folders.of(app('one', names)), given);
  assert.notEqual(folders.of(app('two', ['data'])).data, given.data);
  assert.deepEqual(folders.of(app('three')), {});
});

test('puts a folder where the user wants it, but not at the launcher\'s own files', (t) => {
  const { root, folders } = create(t);
  folders.place(`one/backup=${join(root, 'a=b')}`);
  folders.place(`two/backup=${join(root, 'cf-infra-database')}`);
  assert.deepEqual(folders.placed(), { 'one/backup': join(root, 'a=b'), 'two/backup': join(root, 'cf-infra-database') });
  assert.deepEqual(folders.of(app('one', ['data', 'backup'])), { data: join(root, 'cf-infra-data', 'one', 'data'), backup: join(root, 'a=b') });
  for (const path of ['.', 'cf-infra', 'cf-infra-data', 'cf-infra/node', 'cf-infra-data/x']) assert.throws(() => folders.place(`one/data=${join(root, path)}`), /files of its own/);
  for (const choice of ['', 'data', 'data=x', 'one/data=', '/=x']) assert.throws(() => folders.place(choice), /app\/name=path/);
});
