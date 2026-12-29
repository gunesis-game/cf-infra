import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { ShareOutcome } from '../../src/launcher/app/share-outcome.ts';
import { FileCopier } from '../../src/launcher/file-copier.ts';
import { FileOffers } from '../../src/launcher/file-offers.ts';
import { FolderPaths } from '../../src/launcher/folder-paths.ts';
import { LogFile } from '../../src/launcher/log-file.ts';
import type { RemoteFiles } from '../../src/launcher/remote-files.ts';
import { SharedFiles } from '../../src/launcher/shared-files.ts';
import { Fixtures } from '../fixtures.ts';

/** Two apps of one launcher. */
class Pair {
  readonly dir: string;
  readonly from: SharedFiles;
  readonly to: SharedFiles;

  /** Reads a few bytes at a time, so that something can happen during a copy. */
  constructor(t: TestContext, copier: FileCopier = new FileCopier(4)) {
    this.dir = new Fixtures(t).dir({ 'from/.keep': '', 'to/b.bin': 'old', 'outside/a.bin': 'secret' });
    const [offers, log] = [new FileOffers(() => {}), new LogFile(this.path('log'))];
    // Other launchers are in file-share.test.ts.
    const remote = { fetch: async () => { throw new Error('no connection'); } } as unknown as RemoteFiles;
    const create = (name: string): SharedFiles => new SharedFiles(this.dir, new FolderPaths([this.path(name)]), this.path('incoming'), offers, copier, remote, log);
    [this.from, this.to] = [create('from'), create('to')];
  }

  path(...names: string[]): string {
    return join(this.dir, ...names);
  }

  async offer(content: string | Uint8Array): Promise<string> {
    writeFileSync(this.path('from', 'a.bin'), content);
    return (await this.from.use({ use: 'offer', path: this.path('from', 'a.bin') })).offer!;
  }

  fetch(offer: string, maxBytes = 1000, path = this.path('to', 'b.bin')): Promise<ShareOutcome> {
    return this.to.use({ use: 'fetch', offer, path, maxBytes });
  }

  assertUntouched(): void {
    assert.equal(readFileSync(this.path('to', 'b.bin'), 'utf8'), 'old');
    assert.deepEqual([readdirSync(this.path('to')), existsSync(this.path('incoming')) ? readdirSync(this.path('incoming')) : []], [['b.bin'], []]);
  }
}

test('copies any file, any number of times, as it is then', async (t) => {
  const pair = new Pair(t);
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  const offer = await pair.offer(bytes);
  assert.deepEqual([await pair.fetch(offer, 256), await pair.fetch(offer, 256)], [{}, {}]);
  assert.deepEqual(new Uint8Array(readFileSync(pair.path('to', 'b.bin'))), bytes);
  writeFileSync(pair.path('from', 'a.bin'), '');
  assert.deepEqual(await pair.fetch(offer, 0), {});
  assert.equal(readFileSync(pair.path('to', 'b.bin')).length, 0);
  assert.deepEqual(readdirSync(pair.path('incoming')), []);
  assert.notEqual(await pair.offer('x'), offer);
});

test('an offer ends when its app withdraws it or stops, and no other app can end it', async (t) => {
  const pair = new Pair(t);
  const offer = await pair.offer('old');
  assert.deepEqual(await pair.to.use({ use: 'withdraw', offer }), {});
  assert.deepEqual(await pair.fetch(offer), {});
  for (const _ of [1, 2]) assert.deepEqual(await pair.from.use({ use: 'withdraw', offer }), {});
  assert.deepEqual(await pair.fetch(offer), { reason: 'gone' });
  const again = await pair.offer('new');
  pair.from.stop();
  assert.deepEqual(await pair.fetch(again), { reason: 'gone' });
  assert.match((await pair.from.use({ use: 'offer', path: pair.path('from', 'a.bin') })).wrong!, /has stopped/);
  pair.assertUntouched();
});

test('says why a file cannot be fetched, and leaves nothing behind', async (t) => {
  const pair = new Pair(t);
  const offer = await pair.offer('12345');
  assert.deepEqual(await pair.fetch(offer, 4), { reason: 'too-large' });
  assert.deepEqual(await pair.fetch('made up'), { reason: 'gone' });
  // Another launcher, which cannot be reached.
  assert.deepEqual(await pair.fetch(await new Pair(t).offer('x')), { reason: 'unavailable' });
  rmSync(pair.path('from', 'a.bin'));
  assert.deepEqual(await pair.fetch(offer), { reason: 'gone' });
  mkdirSync(pair.path('from', 'a.bin'));
  assert.deepEqual(await pair.fetch(offer), { reason: 'unavailable' });
  pair.assertUntouched();
  const full = new Pair(t, { copy: async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); } } as unknown as FileCopier);
  assert.deepEqual(await full.fetch(await full.offer('x')), { reason: 'full' });
});

/** Does something once, after the first part of a file was read. */
async function during(t: TestContext, action: () => void): Promise<void> {
  const handle = await open(import.meta.filename, 'r');
  const prototype = Object.getPrototypeOf(handle) as FileHandle;
  await handle.close();
  const read = prototype.read;
  let done = false;
  t.mock.method(prototype, 'read', async function (this: FileHandle, ...values: unknown[]) {
    const result = await Reflect.apply(read, this, values);
    if (!done) action();
    done = true;
    return result;
  });
}

for (const [name, reason, change] of [
  ['grows', 'unavailable', (pair) => appendFileSync(pair.path('from', 'a.bin'), 'more')],
  ['gets shorter', 'unavailable', (pair) => writeFileSync(pair.path('from', 'a.bin'), '1')],
  ['gets other content of the same size', 'unavailable', (pair) => writeFileSync(pair.path('from', 'a.bin'), 'abcdefghij')],
  ['is replaced', 'unavailable', (pair) => { writeFileSync(pair.path('from', 'c.bin'), '1234567890'); renameSync(pair.path('from', 'c.bin'), pair.path('from', 'a.bin')); }],
  ['is of an app that stops', 'gone', (pair) => pair.from.stop()],
  ['is fetched by an app that stops', 'unavailable', (pair) => pair.to.stop()],
] as [string, string, (pair: Pair) => void][]) {
  test(`a copy fails when the file ${name}`, async (t) => {
    const pair = new Pair(t);
    const offer = await pair.offer('1234567890');
    await during(t, () => change(pair));
    assert.deepEqual(await pair.fetch(offer), { reason });
    pair.assertUntouched();
  });
}

test('refuses wrong sizes, and paths outside the folders of the app, also through a link', async (t) => {
  const pair = new Pair(t);
  const offer = await pair.offer('new');
  // A junction, because a link to a file needs a special permission on Windows.
  for (const name of ['from', 'to']) symlinkSync(pair.path('outside'), pair.path(name, 'link'), 'junction');
  mkdirSync(pair.path('to', 'folder'));
  const outside = /is not in a folder of the app/;
  for (const [path, expected] of [
    [pair.path('outside', 'a.bin'), outside],
    // The same answer, so that an app does not learn what is there.
    [pair.path('outside', 'none'), outside],
    [pair.path('from', 'link', 'a.bin'), outside],
    [`${pair.path('from')}/../outside/a.bin`, outside],
    [pair.path('from'), outside],
    ['a.bin', /is not a full path/],
    [undefined, /is not a full path/],
    [pair.path('from', 'none'), /there is no file/],
  ] as [string, RegExp][]) assert.match((await pair.from.use({ use: 'offer', path })).wrong!, expected);
  for (const [path, expected] of [
    [pair.path('outside', 'b.bin'), outside],
    [pair.path('none', 'b.bin'), outside],
    [pair.path('from', 'b.bin'), outside],
    [pair.path('to', 'link', 'b.bin'), outside],
    [pair.path('to'), outside],
    ['b.bin', /is not a full path/],
    [pair.path('to', 'none', 'b.bin'), /does not exist/],
    [pair.path('to', 'folder'), /is not a file/],
    [pair.path('to', 'link'), /is not a file/],
  ] as [string, RegExp][]) assert.match((await pair.fetch(offer, 100, path)).wrong!, expected);
  for (const size of [-1, 1.5, NaN, Infinity, '9' as unknown as number]) assert.match((await pair.fetch(offer, size)).wrong!, /is not a number of bytes/);
  assert.deepEqual(readdirSync(pair.path('outside')), ['a.bin']);
});

test('a link that changes after the offer does not lead outside', async (t) => {
  const pair = new Pair(t);
  mkdirSync(pair.path('from', 'sub'));
  writeFileSync(pair.path('from', 'sub', 'a.bin'), 'mine');
  const { offer } = await pair.from.use({ use: 'offer', path: pair.path('from', 'sub', 'a.bin') });
  rmSync(pair.path('from', 'sub'), { recursive: true });
  symlinkSync(pair.path('outside'), pair.path('from', 'sub'), 'junction');
  assert.deepEqual(await pair.fetch(offer!), { reason: 'unavailable' });
  pair.assertUntouched();
});
