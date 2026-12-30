import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { launcherLibraries } from '../../src/launcher-libraries.ts';
import { Computer } from './computer.ts';

const own = { headers: { 'sec-fetch-site': 'same-origin' } };

/** An app on the channel `family` that does with files what the browser asks for, and saves one while it stops. */
const sharing = (version: string): Record<string, string> => ({
  'src/data.ts': "import type { Folder } from '../config/folder.ts';\n\nexport interface Data extends Folder {}\n",
  'src/album.ts': "import type { SharedUserFiles } from '../config/shared-user-files.ts';\n\nexport interface Album extends SharedUserFiles {}\n",
  'src/notes.ts': "import type { UserFiles } from '../config/user-files.ts';\n\nexport interface Notes extends UserFiles {}\n",
  'src/app.ts': `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../config/context.ts';
import type { GroupChannel } from '../config/group-channel.ts';
import type { StopContext } from '../config/stop-context.ts';
import type { UserFilesError } from '../config/user-files-error.ts';
import type { Album } from './album.ts';
import type { Data } from './data.ts';
import type { Notes } from './notes.ts';

export class App implements GroupChannel<'family'> {
  readonly #album: Album;
  readonly #data: Data;
  readonly #notes: Notes;

  constructor(album: Album, data: Data, notes: Notes) {
    this.#album = album;
    this.#data = data;
    this.#notes = notes;
  }

  async handle(context: Context): Promise<Response> {
    const values = new URL(context.request.url).searchParams;
    const [use, path, file] = [values.get('use'), values.get('path') ?? 'photo.bin', join(this.#data.path, 'photo.bin')];
    const [revision, max] = [values.get('revision') ?? undefined, Number(values.get('max') ?? 100_000_000)];
    try {
      if (use === 'save' || use === 'keep') writeFileSync(file, new Uint8Array(Number(values.get('size') ?? 3_000_000)).fill(Number(values.get('fill') ?? 200)));
      if (use === 'save') return new Response(await this.#album.save(context, path, file, revision));
      if (use === 'keep') return new Response(String(await this.#notes.save(context, path, file)));
      if (use === 'fetch') return new Response(await this.#album.fetch(context, path, join(this.#data.path, values.get('target') ?? 'got.bin'), max));
      if (use === 'bring') return Response.json(await this.#notes.fetch(context, path, join(this.#data.path, 'got.bin'), max));
      if (use === 'list') return Response.json((await this.#album.list(context)).map((one) => ({ ...one, date: one.savedAt instanceof Date })));
      if (use === 'write') return new Response(await this.#album.write(context, path, 'text', revision));
      if (use === 'read') return Response.json(await this.#album.read(context, path) ?? null);
      if (use === 'remove') return new Response(String(await this.#album.remove(context, path, revision!)));
      if (use === 'lie') await this.#album.list({ ...context });
      if (use === 'steal') process.send!({ type: 'files', id: 99, files: 'Other', use: 'list' });
      return new Response('${version}');
    } catch (error) {
      return new Response(\`\${(error as Error).name} \${(error as UserFilesError).reason}: \${(error as Error).message}\`);
    }
  }

  async beforeStop(context: StopContext): Promise<void> {
    await this.#album.write(context, 'bye.txt', 'bye');
  }
}
`,
});

test('apps on one channel have the same files, whatever package they are of', async (t) => {
  const computer = await Computer.start(t);
  // Left from a sudden end.
  mkdirSync(join(computer.home, 'incoming'));
  writeFileSync(join(computer.home, 'incoming', 'part'), 'x');
  const ask = async (name: string, values: Record<string, string>): Promise<string> => (await computer.browser.send(computer.url(`/notes/?${new URLSearchParams(values)}`, name), own)).text;
  const other = await computer.app(undefined, 'other', sharing('other'));
  await computer.publish([await computer.app(undefined, 'demo', sharing('one')), other]);
  await computer.open();
  await computer.enter();
  await computer.enter('other');

  const revision = await ask('demo', { use: 'save' });
  assert.match(revision, /^[\w-]+$/);
  assert.equal(await ask('other', { use: 'fetch' }), revision);
  const got = join(computer.home, 'folders/other', readdirSync(join(computer.home, 'folders/other'))[0], 'got.bin');
  assert.deepEqual(readFileSync(got), Buffer.alloc(3_000_000, 200));
  assert.deepEqual(readdirSync(join(computer.home, 'incoming')), []);
  const [{ savedAt, ...listed }] = JSON.parse(await ask('other', { use: 'list' }));
  assert.deepEqual(listed, { path: 'photo.bin', size: 3_000_000, revision, savedBy: { user: 'u1', email: 'ann@example.test' }, date: true });

  assert.equal(await ask('other', { use: 'fetch', max: '2999999' }), 'UserFilesError too-large: the files are not available: too-large');
  assert.equal(await ask('other', { use: 'write', path: 'photo.bin' }), 'UserFilesError changed: the files are not available: changed');
  assert.match(await ask('demo', { use: 'lie' }), /^TypeError undefined: pass the same context/);
  const text = await ask('other', { use: 'write', path: 'a/b.txt' });
  assert.deepEqual(JSON.parse(await ask('demo', { use: 'read', path: 'a/b.txt' })), { text: 'text', revision: text });
  assert.equal(await ask('demo', { use: 'remove', path: 'a/b.txt', revision: text }), 'undefined');
  assert.equal(await ask('other', { use: 'read', path: 'a/b.txt' }), 'null');

  // The stop context is accepted.
  await computer.publish([await computer.app(undefined, 'demo', sharing('two')), other]);
  await computer.update();
  assert.equal(await ask('demo', {}), 'two');
  assert.equal(JSON.parse(await ask('other', { use: 'read', path: 'bye.txt' })).text, 'bye');

  // An app that uses an interface that it did not declare is stopped.
  await ask('demo', { use: 'steal' });
  assert.equal(await ask('demo', {}).then((text) => text === 'two' ? text : ask('demo', {})), 'two');
  assert.match(readFileSync(join(computer.home, 'logs/demo.log'), 'utf8'), /demo sent something wrong: files of an interface that it did not declare/);
});

test('files come straight from another launcher over WebRTC, and from Google Drive if that does not work', async (t) => {
  const ann = await Computer.start(t);
  const { page } = ann;
  const { google } = page.relay;
  const app = await ann.app(undefined, 'demo', sharing('one'));
  const open = async (computer: Computer): Promise<void> => {
    computer.libraries = launcherLibraries;
    // Really the port is the same on every computer. Here both are on this one.
    await computer.publish([{ ...app, pathUrl: app.pathUrl.replace(`:${ann.port}`, `:${computer.port}`) }]);
    await computer.open();
    await computer.enter();
  };
  await open(ann);
  page.user = { user: 'u2', email: 'bob@example.test' };
  const bob = await Computer.start(t, page);
  await open(bob);
  const ask = async (computer: Computer, values: Record<string, string>): Promise<string> => (await computer.browser.send(computer.url(`/notes/?${new URLSearchParams(values)}`), own)).text;
  const got = (computer: Computer): Buffer => readFileSync(join(computer.home, 'folders/demo', readdirSync(join(computer.home, 'folders/demo'))[0], 'got.bin'));
  const downloads = (): number => google.requests.filter(({ url }) => url.includes('alt=media')).length;
  const size = 40_000_000;

  // A computer that nobody uses for a while leaves the relay, but one with an app on a channel stays.
  const first = await ask(ann, { use: 'save', size: String(size) });
  assert.equal(await ask(bob, { use: 'fetch' }), first);
  assert.ok(got(bob).equals(Buffer.alloc(size, 200)));
  // Also small ones, many at the same time.
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  const revisions = new Map<string, string>();
  for (const [index, path] of names.entries()) revisions.set(path, await ask(ann, { use: 'save', path, size: '10', fill: String(index) }));
  // Each to a place of its own, because Windows refuses some of several that replace one file at the same time.
  assert.deepEqual(await Promise.all(names.map((path) => ask(bob, { use: 'fetch', path, target: `${path}.bin` }))), names.map((path) => revisions.get(path)));
  assert.equal(downloads(), 0);

  // Bob has it now, so he can pass it on, and the one who saved it is not needed.
  const second = await ask(bob, { use: 'save', size: '20', revision: first });
  assert.equal(await ask(ann, { use: 'fetch' }), second);
  assert.deepEqual(got(ann), Buffer.alloc(20, 200));
  assert.equal(downloads(), 0);

  // Private files do not reach the other user.
  assert.equal(await ask(ann, { use: 'keep', path: 'secret', size: '30' }), 'undefined');
  assert.equal(await ask(bob, { use: 'bring', path: 'secret' }), 'false');

  // Without the contents on Ann's computer, they come from her Google Drive.
  const third = await ask(ann, { use: 'save', path: 'rare', size: '5000000', fill: '7' });
  const address = createHash('sha256').update(Buffer.alloc(5_000_000, 7)).digest('hex');
  writeFileSync(join(ann.home, 'contents', address), 'damaged');
  assert.equal(await ask(bob, { use: 'fetch', path: 'rare' }), third);
  assert.ok(got(bob).equals(Buffer.alloc(5_000_000, 7)));
  assert.ok(downloads() > 0);

  // When nobody who has it is there, the file is still listed.
  const fourth = await ask(ann, { use: 'save', path: 'last', size: '10', fill: '9' });
  await ann.stop();
  await wait(500);
  assert.match(await ask(bob, { use: 'fetch', path: 'last' }), /^UserFilesError unavailable/);
  assert.ok(JSON.parse(await ask(bob, { use: 'list' })).some((one: { path: string; revision: string }) => one.path === 'last' && one.revision === fourth));
});
