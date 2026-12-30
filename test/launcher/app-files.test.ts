import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FilesOutcome } from '../../src/launcher/app/files-outcome.ts';
import { AppFiles } from '../../src/launcher/drive/app-files.ts';
import { ContentCache } from '../../src/launcher/drive/content-cache.ts';
import { DriveCare } from '../../src/launcher/drive/drive-care.ts';
import { DriveRequests } from '../../src/launcher/drive/drive-requests.ts';
import { DriveTransfer } from '../../src/launcher/drive/drive-transfer.ts';
import { FolderPaths } from '../../src/launcher/drive/folder-paths.ts';
import { ManifestCopy } from '../../src/launcher/drive/manifest-copy.ts';
import type { PeerFiles } from '../../src/launcher/drive/peer-files.ts';
import { UserDrive } from '../../src/launcher/drive/user-drive.ts';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import type { InstalledApp } from '../../src/launcher/installed-app.ts';
import { LogFile } from '../../src/launcher/log-file.ts';
import type { RelayConnection } from '../../src/launcher/relay-connection.ts';
import type { SignIn } from '../../src/launcher/sign-in.ts';
import { RelayFrames } from '../../src/relay/relay-frames.ts';
import { FakeRelay } from '../fake-relay.ts';
import type { FakeSocket } from '../fake-socket.ts';
import { Fixtures } from '../fixtures.ts';

const frames = new RelayFrames();
const hash = (content: string | Uint8Array): string => createHash('sha256').update(content).digest('hex');

/** The files of one app on one launcher, with the real relay and a Google Drive that is not. */
class Place {
  readonly dir: string;
  readonly relay: FakeRelay;
  readonly files: AppFiles;
  readonly manifest: ManifestCopy;
  readonly cache: ContentCache;
  readonly care: DriveCare;
  readonly #user: { user: string; email: string };
  #socket: FakeSocket | undefined;
  #count = 0;

  /** Reads a few bytes at a time, so that something can happen during a copy. */
  constructor(t: TestContext, relay = new FakeRelay(), name = 'ann', app = '@a/demo') {
    this.relay = relay;
    // Before the folder goes, because Windows keeps a file that is open.
    t.after(() => this.manifest.close());
    this.dir = new Fixtures(t).dir({ 'app/b.bin': 'old', 'outside/a.bin': 'secret' });
    this.#user = { user: `u-${name}`, email: `${name}@example.test` };
    const [home, log] = [new HomeFolder(this.path('home')), new LogFile(this.path('log'))];
    const signIn = { identity: async () => this.#user } as unknown as SignIn;
    const requests = new DriveRequests({ send: (_channel: string, _app: string, state: Uint8Array) => this.#send(state) } as unknown as RelayConnection);
    const transfer = new DriveTransfer(requests);
    this.cache = new ContentCache(home, 100);
    this.manifest = new ManifestCopy(this.path('home', 'manifest.db'), requests, () => {});
    this.care = new DriveCare(signIn, requests, this.manifest, this.cache, transfer, () => true, log);
    // Other launchers are in shared-user-files.test.ts.
    const peers = { fetch: async () => false } as unknown as PeerFiles;
    const drive = new UserDrive(this.manifest, this.cache, peers, transfer, requests, log);
    const installed = { package: app, wiring: { channel: { kind: 'group', name: 'family' }, userFiles: ['Notes'], sharedUserFiles: ['Album'] } } as unknown as InstalledApp;
    this.files = new AppFiles(installed, new FolderPaths([this.path('app')]), drive, this.cache, signIn, log, 4);
  }

  static async start(...values: ConstructorParameters<typeof Place>): Promise<Place> {
    const place = new Place(...values);
    const { google } = place.relay;
    const ask = async (line: object): Promise<string> => Buffer.from((await place.#send(Buffer.from(JSON.stringify(line)))).body).toString();
    const { address } = JSON.parse(await ask({ start: { state: 'a-random-value-of-the-launcher' } }));
    await ask({ connect: { code: new URL(google.consent(new URL(address))).searchParams.get('code') } });
    return place;
  }

  path(...names: string[]): string {
    return join(this.dir, ...names);
  }

  put(content: string | Uint8Array, name = 'a.bin'): string {
    writeFileSync(this.path('app', name), content);
    return this.path('app', name);
  }

  save(path: string, content: string | Uint8Array, files = 'Notes', revision?: string): Promise<FilesOutcome> {
    return this.files.use(files, { use: 'save', path, source: this.put(content), revision });
  }

  fetch(path: string, maxBytes = 1000, target = this.path('app', 'b.bin'), files = 'Notes'): Promise<FilesOutcome> {
    return this.files.use(files, { use: 'fetch', path, target, maxBytes });
  }

  /** Forgets the contents, so that they have to come from Google Drive. */
  forget(): void {
    rmSync(this.path('home', 'contents'), { recursive: true, force: true });
  }

  /** The app's file is as it was, and nothing that is not complete is left. */
  assertUntouched(): void {
    assert.equal(readFileSync(this.path('app', 'b.bin'), 'utf8'), 'old');
    assert.deepEqual(existsSync(this.path('home', 'incoming')) ? readdirSync(this.path('home', 'incoming')) : [], []);
  }

  async #send(state: Uint8Array): Promise<{ status: number; headers: [string, string][]; body: Uint8Array }> {
    if (this.#socket === undefined) {
      const headers = { 'x-identity': encodeURIComponent(JSON.stringify(this.#user)) };
      this.#socket = (await this.relay.get('relay').fetch(new Request('https://relay.invalid/relay', { headers })) as unknown as { socket: FakeSocket }).socket;
    }
    const [socket, id] = [this.#socket, ++this.#count];
    await this.relay.receive(socket, frames.encode({ id, channel: 'drive', text: false }, state).buffer);
    for (const message of socket.sent.splice(0)) {
      const { head, body } = frames.decode((message as Uint8Array).slice().buffer)!;
      if (head.changed !== undefined) this.manifest.receive(head.changed as Parameters<ManifestCopy['receive']>[0]);
      if (head.id === id) return { ...head.answer as { status: number; headers: [string, string][] }, body };
    }
    throw new Error('no answer');
  }
}

test('keeps any file, and text as text', async (t) => {
  const place = await Place.start(t);
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  assert.ok((await place.save('holiday/photo.png', bytes)).revision);
  for (const forgotten of [false, true]) {
    if (forgotten) place.forget();
    assert.ok((await place.fetch('holiday/photo.png', 256)).revision);
    assert.deepEqual(new Uint8Array(readFileSync(place.path('app', 'b.bin'))), bytes);
  }
  // A file and what looks like a folder can have the same name.
  assert.ok((await place.files.use('Notes', { use: 'write', path: 'holiday', text: '\ufeffmörë' })).revision);
  assert.equal((await place.files.use('Notes', { use: 'read', path: 'holiday' })).text, '\ufeffmörë');
  assert.ok((await place.save('empty', '')).revision);
  place.forget();
  assert.ok((await place.fetch('empty', 0)).revision);
  assert.equal(readFileSync(place.path('app', 'b.bin')).length, 0);
  assert.deepEqual((await place.files.use('Notes', { use: 'list' })).files!.map(({ path, size }) => [path, size]).sort(), [['empty', 0], ['holiday', 9], ['holiday/photo.png', 256]]);
  assert.match((await place.files.use('Notes', { use: 'read', path: 'holiday/photo.png' })).wrong!, /is not text/);
  assert.deepEqual(await place.fetch('none'), {});
  assert.deepEqual(await place.files.use('Notes', { use: 'read', path: 'none' }), {});
  assert.deepEqual(await place.files.use('Notes', { use: 'remove', path: 'none' }), {});
  assert.deepEqual(readdirSync(place.path('home', 'incoming')), []);
});

test('every place sees a change at once, and shared files are the same for every app on the channel', async (t) => {
  const relay = new FakeRelay();
  const [ann, bob] = [await Place.start(t, relay), await Place.start(t, relay, 'bob', '@b/other')];
  const { revision } = await ann.save('plan', 'one', 'Album');
  await ann.save('mine', 'x');
  const [found] = (await bob.files.use('Album', { use: 'list' })).files!;
  assert.deepEqual([found.path, found.size, found.revision, found.savedBy], ['plan', 3, revision, { user: 'u-ann', email: 'ann@example.test' }]);
  assert.ok(Math.abs(Date.now() - found.savedAt) < 60_000);
  assert.deepEqual(await bob.files.use('Notes', { use: 'list' }), { files: [] });
  assert.equal((await bob.files.use('Album', { use: 'read', path: 'plan' })).text, 'one');

  const uploads = relay.google.requests.length;
  assert.deepEqual(await bob.save('plan', 'two', 'Album'), { reason: 'changed' });
  // Not after everything was sent.
  assert.equal(relay.google.requests.length, uploads);
  const second = await bob.save('plan', 'two', 'Album', revision);
  assert.notEqual(second.revision, revision);
  assert.deepEqual(await ann.files.use('Album', { use: 'read', path: 'plan' }), { text: 'two', revision: second.revision });
  assert.deepEqual(await ann.files.use('Album', { use: 'remove', path: 'plan', revision }), { reason: 'changed' });
  assert.match((await ann.files.use('Album', { use: 'remove', path: 'plan' })).wrong!, /revision/);
  assert.deepEqual(await ann.files.use('Album', { use: 'remove', path: 'plan', revision: second.revision }), {});
  assert.deepEqual(await bob.files.use('Album', { use: 'read', path: 'plan' }), {});
});

test('takes the contents that a file has now, also when it is changed while they are fetched', async (t) => {
  const relay = new FakeRelay();
  const [ann, bob] = [await Place.start(t, relay), await Place.start(t, relay, 'bob')];
  const { revision } = await ann.save('plan', 'one', 'Album');
  const read = bob.cache.read.bind(bob.cache);
  let change = async (): Promise<void> => {
    change = async () => {};
    await ann.save('plan', 'second', 'Album', revision);
  };
  bob.cache.read = async (address) => {
    await change();
    return read(address);
  };
  assert.equal((await bob.files.use('Album', { use: 'read', path: 'plan' })).text, 'second');
});

test('says why a file is not available, and leaves nothing behind', async (t) => {
  const place = await Place.start(t);
  await place.save('a', '12345');
  assert.deepEqual(await place.fetch('a', 4), { reason: 'too-large' });
  place.forget();
  // Someone changed it in Google Drive itself, so these are not the contents.
  place.relay.google.files.overwrite(hash('12345'), '54321');
  assert.deepEqual(await place.fetch('a'), { reason: 'unavailable' });
  place.relay.google.drive = () => new Response('down', { status: 500 });
  assert.deepEqual(await place.fetch('a'), { reason: 'unavailable' });
  assert.deepEqual(await place.save('b', 'new'), { reason: 'unavailable' });
  assert.equal((await place.files.use('Notes', { use: 'list' })).files!.length, 1);
  place.relay.google.revoke();
  place.relay.google.drive = undefined;
  assert.deepEqual(await place.save('b', 'new'), { reason: 'not-allowed' });
  place.assertUntouched();
  place.files.stop();
  assert.deepEqual(await place.save('b', 'new'), { reason: 'unavailable' });
});

test('contents that are damaged on the disk come from Google Drive again', async (t) => {
  const place = await Place.start(t);
  await place.save('a', 'good');
  for (const use of [() => place.fetch('a'), () => place.files.use('Notes', { use: 'read', path: 'a' })]) {
    writeFileSync(place.path('home', 'contents', hash('good')), 'evil');
    assert.ok((await use()).revision);
    assert.equal(readFileSync(place.path('home', 'contents', hash('good')), 'utf8'), 'good');
  }
  assert.equal(readFileSync(place.path('app', 'b.bin'), 'utf8'), 'good');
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

for (const [name, change] of [
  ['grows', (place) => appendFileSync(place.path('app', 'a.bin'), 'more')],
  ['gets shorter', (place) => writeFileSync(place.path('app', 'a.bin'), '1')],
  ['gets other content of the same size', (place) => writeFileSync(place.path('app', 'a.bin'), 'abcdefghij')],
  ['is replaced', (place) => renameSync(place.put('1234567890', 'c.bin'), place.path('app', 'a.bin'))],
  ['is of an app that stops', (place) => place.files.stop()],
] as [string, (place: Place) => void][]) {
  test(`nothing is saved when the file ${name}`, async (t) => {
    const place = await Place.start(t);
    place.put('1234567890');
    await during(t, () => change(place));
    assert.deepEqual(await place.files.use('Notes', { use: 'save', path: 'a', source: place.path('app', 'a.bin') }), { reason: 'unavailable' });
    t.mock.restoreAll();
    assert.deepEqual(await place.files.use('Notes', { use: 'list' }), { files: [] });
    place.assertUntouched();
  });
}

test('refuses wrong values, and paths outside the folders of the app, also through a link', async (t) => {
  const place = await Place.start(t);
  await place.save('a', 'new');
  // A junction, because a link to a file needs a special permission on Windows.
  symlinkSync(place.path('outside'), place.path('app', 'link'), 'junction');
  mkdirSync(place.path('app', 'folder'));
  const outside = /is not in a folder of the app/;
  for (const [source, expected] of [
    [place.path('outside', 'a.bin'), outside],
    // The same answer, so that an app does not learn what is there.
    [place.path('outside', 'none'), outside],
    [place.path('app', 'link', 'a.bin'), outside],
    [`${place.path('app')}/../outside/a.bin`, outside],
    [place.path('app'), outside],
    ['a.bin', /is not a full path/],
    [undefined, /is not a full path/],
    [place.path('app', 'none'), /there is no file/],
  ] as [string, RegExp][]) assert.match((await place.files.use('Notes', { use: 'save', path: 'x', source })).wrong!, expected);
  for (const [target, expected] of [
    [place.path('outside', 'b.bin'), outside],
    [place.path('none', 'b.bin'), outside],
    [place.path('app', 'link', 'b.bin'), outside],
    [place.path('app'), outside],
    ['b.bin', /is not a full path/],
    [place.path('app', 'none', 'b.bin'), /does not exist/],
    [place.path('app', 'folder'), /is not a file/],
    [place.path('app', 'link'), /is not a file/],
  ] as [string, RegExp][]) assert.match((await place.fetch('a', 100, target)).wrong!, expected);
  for (const size of [-1, 1.5, NaN, Infinity, '9' as unknown as number]) assert.match((await place.fetch('a', size)).wrong!, /is not a number of bytes/);
  for (const path of ['', '/a', 'a/', 'a//b', '..', 'A', 'a'.repeat(33), undefined as unknown as string]) assert.match((await place.fetch(path)).wrong!, /is not a path/);
  assert.match((await place.files.use('Notes', { use: 'write', path: 'x', text: '\ud800' })).wrong!, /lone surrogates/);
  assert.deepEqual(readdirSync(place.path('outside')), ['a.bin']);
});

test('the copy of the manifest starts again when it is damaged, or of another manifest', async (t) => {
  const relay = new FakeRelay();
  const first = await Place.start(t, relay);
  await first.save('a', 'x');
  const second = new Place(t, relay);
  mkdirSync(second.path('home'));
  writeFileSync(second.path('home', 'manifest.db'), 'this is not a database, but it is long enough to be taken for one'.repeat(20));
  assert.equal((await second.files.use('Notes', { use: 'list' })).files!.length, 1);
  // As after the storage was lost.
  relay.storage.kv.put('manifest', { id: 'another', number: 0, forgotten: 0, day: '', start: 0 });
  relay.storage.sql.exec('DELETE FROM entries');
  assert.deepEqual(await second.files.use('Notes', { use: 'list' }), { files: [] });
});

test('brings back what the user deleted in Google Drive, and forgets what nobody needs', async (t) => {
  const place = await Place.start(t);
  await place.save('a', 'keep');
  await place.save('b', 'x'.repeat(80));
  await place.save('c', 'y'.repeat(80));
  await place.save('d', 'gone');
  await place.files.use('Notes', { use: 'remove', path: 'd' });
  const contents = (): string[] => readdirSync(place.path('home', 'contents')).sort();
  const { files } = place.relay.google;
  for (const file of files.files.values()) if (file.name === hash('keep')) file.trashed = true;
  await place.care.tidy();
  assert.ok(files.has('keep'));
  // New contents stay, because they can be of a file that is being saved.
  assert.equal(contents().length, 4);
  // Then the ones that were used last, as far as there is room.
  for (const [index, text] of ['x'.repeat(80), 'y'.repeat(80), 'keep', 'gone'].entries()) {
    const time = new Date(Date.now() - (10 - index) * 60 * 60_000);
    utimesSync(place.path('home', 'contents', hash(text)), time, time);
  }
  await place.care.tidy();
  assert.deepEqual(contents(), [hash('keep'), hash('y'.repeat(80))].sort());
  assert.equal((await place.files.use('Notes', { use: 'read', path: 'b' })).text, 'x'.repeat(80));
});
