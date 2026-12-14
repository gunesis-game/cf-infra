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
  return { root, folders: new AppFolders(new HomeFolder(root)) };
}

/** An app that asks for folders with these names. */
const app = (name: string, names: string[] = []): ListedApp => ({ name, wiring: { folders: names } }) as ListedApp;

test('gives every app folders of its own, the same ones every time', (t) => {
  const { root, folders } = create(t);
  const names = ['data', 'Data', 'DATA', 'con', 'größe', '$'];
  const given = folders.of(app('one', names));
  assert.deepEqual(Object.keys(given), names);
  assert.equal(given.data, join(root, 'folders', 'one', 'data'));
  assert.equal(new Set(Object.values(given).map((folder) => folder.toLowerCase())).size, names.length);
  assert.ok(Object.values(given).every((folder) => existsSync(folder)));
  assert.deepEqual(folders.of(app('one', names)), given);
  assert.notEqual(folders.of(app('two', ['data'])).data, given.data);
  assert.deepEqual(folders.of(app('three')), {});
});
