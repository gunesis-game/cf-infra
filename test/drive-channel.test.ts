import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

const frames = new RelayFrames();
const ann = { user: 'u-ann', email: 'Ann@example.test' };
const notes = { app: '@a/notes', files: 'Notes' };
const part = 4 * 1024 * 1024;

/** A launcher that is connected to the relay, and talks to the channel `drive`. */
class Launcher {
  readonly relay: FakeRelay;
  readonly socket: FakeSocket;
  #id = 0;

  constructor(relay: FakeRelay, socket: FakeSocket) {
    this.relay = relay;
    this.socket = socket;
  }

  static async connect(relay: FakeRelay, identity = ann, sealed?: string): Promise<Launcher> {
    const headers: Record<string, string> = { 'x-identity': encodeURIComponent(JSON.stringify(identity)) };
    if (sealed !== undefined) headers['x-drive'] = sealed;
    const response = await relay.get('relay').fetch(new Request('https://relay.invalid/relay', { headers }));
    return new Launcher(relay, (response as unknown as { socket: FakeSocket }).socket);
  }

  /** Returns the answer of the relay, with the body as text. */
  async drive(line: object, body: string | Uint8Array = ''): Promise<{ status: number; headers: [string, string][]; body: string; bytes: Uint8Array }> {
    const id = ++this.#id;
    const state = Buffer.concat([Buffer.from(`${JSON.stringify(line)}\n`), Buffer.from(body)]);
    await this.relay.receive(this.socket, frames.encode({ id, channel: 'drive', senderApp: 'cf-infra', text: false }, state).buffer);
    // The answer to this one, also when others run at the same time.
    const index = this.socket.sent.findIndex((sent) => frames.decode((sent as Uint8Array).slice().buffer)!.head.id === id);
    assert.notEqual(index, -1);
    const { head, body: content } = frames.decode((this.socket.sent.splice(index, 1)[0] as Uint8Array).slice().buffer)!;
    const { status, headers } = head.answer as { status: number; headers: [string, string][] };
    return { status, headers, body: Buffer.from(content).toString(), bytes: content };
  }

  /** What the launcher does: start, the user agrees at Google, and connect. Returns the sealed copy. */
  async connectDrive(): Promise<string> {
    const started = await this.drive({ start: { state: 'a-random-value-of-the-launcher' } });
    assert.equal(started.status, 200);
    const back = new URL(this.relay.google.consent(new URL(JSON.parse(started.body).address)));
    assert.equal(back.searchParams.get('state'), 'a-random-value-of-the-launcher');
    const connected = await this.drive({ connect: { code: back.searchParams.get('code') } });
    assert.equal(connected.status, 200, connected.body);
    return connected.body;
  }

  /** Writes in parts, as the launcher does. Returns the status of the last part. */
  async write(name: string, text: string, files = notes): Promise<number> {
    const bytes = Buffer.from(text);
    let answer = await this.drive({ write: { ...files, name, size: bytes.length } }, bytes.subarray(0, part));
    for (let offset = part; answer.status === 202; offset += part) {
      answer = await this.drive({ write: { next: this.#next(answer.headers) } }, bytes.subarray(offset, offset + part));
    }
    return answer.status;
  }

  /** Reads in parts, as the launcher does. Undefined if there is no such file. */
  async read(name: string, files = notes): Promise<string | undefined> {
    let answer = await this.drive({ read: { ...files, name } });
    if (answer.status === 404) return undefined;
    assert.equal(answer.status, 200, answer.body);
    const parts = [answer.bytes];
    while (answer.headers.some(([header]) => header === 'x-next')) {
      answer = await this.drive({ read: { next: this.#next(answer.headers) } });
      parts.push(answer.bytes);
    }
    return Buffer.concat(parts).toString();
  }

  async list(files = notes): Promise<string[]> {
    return JSON.parse((await this.drive({ list: files })).body).names.sort();
  }

  #next(headers: [string, string][]): string {
    return headers.find(([header]) => header === 'x-next')![1];
  }
}

test('connects Drive after the sign-in, and keeps the files of the user in it', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.connect(relay);
  assert.equal((await launcher.drive({ list: notes })).status, 401);

  const started = await launcher.drive({ start: { state: 'a-random-value-of-the-launcher' } });
  const address = new URL(JSON.parse(started.body).address);
  assert.equal(address.origin + address.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual(Object.fromEntries(address.searchParams), {
    client_id: 'drive-client', redirect_uri: 'http://127.0.0.1:4100/drive-connected', response_type: 'code',
    scope: 'openid email https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent',
    login_hint: ann.email, state: 'a-random-value-of-the-launcher',
  });
  // Without the client secret, which only the relay has, the code is of no use.
  const code = new URL(google.consent(address)).searchParams.get('code')!;
  const stolen = await google.fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: 'drive-client', redirect_uri: google.secrets.DRIVE_RETURN }) });
  assert.equal(stolen.status, 400);
  const connected = await launcher.drive({ connect: { code } });
  assert.equal(connected.status, 200);
  const sealed = connected.body;
  // Nothing of Google can be read in the copy.
  assert.doesNotMatch(Buffer.from(sealed, 'base64url').toString('latin1'), /g-refresh|g-access|u-ann/);

  assert.equal(await launcher.read('tea.md'), undefined);
  assert.equal(await launcher.write('tea.md', 'green'), 200);
  assert.equal(await launcher.write('cake', ''), 200);
  assert.equal(await launcher.read('tea.md'), 'green');
  assert.equal(await launcher.read('cake'), '');
  assert.equal(await launcher.write('tea.md', 'black, ünd mörë'), 200);
  assert.equal(await launcher.read('tea.md'), 'black, ünd mörë');
  assert.deepEqual(await launcher.list(), ['cake', 'tea.md']);
  assert.equal((await launcher.drive({ remove: { ...notes, name: 'cake' } })).status, 200);
  assert.equal((await launcher.drive({ remove: { ...notes, name: 'cake' } })).status, 200);
  assert.deepEqual(await launcher.list(), ['tea.md']);
  // In one folder that the user can see, and in the bin when removed, so that the user can take it back.
  const all = [...google.files.files.values()];
  assert.deepEqual(all.map(({ name, trashed }) => [name, trashed]), [['cf-infra', false], ['tea.md', false], ['cake', true]]);
  assert.ok(all.slice(1).every(({ parents }) => parents[0] === all[0].id));
  // Nothing is kept in the storage, and the copy is never sent to apps.
  assert.equal(relay.storage.kv.writes, 1);

  // A new connection brings the copy, and the relay renews Google's token itself.
  const next = await Launcher.connect(relay, ann, sealed);
  google.expire();
  assert.equal(await next.read('tea.md'), 'black, ünd mörë');
  assert.deepEqual(await next.list(), ['tea.md']);
  assert.equal(google.renewals, 1);
});

test('an upload can keep the path of the file being changed, but cannot switch files', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  assert.equal(await launcher.write('notes.md', 'first'), 200);
  const { google } = relay;
  let wrongFile = true;
  let puts = 0;
  google.drive = async (request) => {
    const url = new URL(request.url);
    if (request.method === 'PUT') {
      puts++;
      url.pathname = '/upload/drive/v3/files';
      return google.files.handle(new Request(url, request));
    }
    const response = await google.files.handle(request);
    if (request.method === 'PATCH' && response.headers.has('location')) {
      const location = new URL(response.headers.get('location')!);
      location.pathname = url.pathname + (wrongFile ? '-other' : '');
      response.headers.set('location', location.href);
    }
    return response;
  };
  assert.equal(await launcher.write('notes.md', 'wrong'), 503);
  assert.equal(puts, 0);
  assert.equal(google.files.text('notes.md'), 'first');
  wrongFile = false;
  assert.equal(await launcher.write('notes.md', 'second'), 200);
  assert.equal(puts, 1);
  assert.equal(google.files.text('notes.md'), 'second');
});

test('reads and writes a large file in parts, and only shows it whole', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  const old = 'old text';
  await launcher.write('big.txt', old);
  const large = 'ä'.repeat(5_000_000);
  const first = await launcher.drive({ write: { ...notes, name: 'big.txt', size: Buffer.byteLength(large) } }, Buffer.from(large).subarray(0, part));
  assert.equal(first.status, 202);
  // Not before the last part.
  assert.equal(await launcher.read('big.txt'), old);
  const sealed = first.headers.find(([name]) => name === 'x-next')![1];
  assert.doesNotMatch(Buffer.from(sealed, 'base64url').toString('latin1'), /upload|googleapis/);
  assert.equal((await launcher.drive({ write: { next: sealed } }, 'too short')).status, 400);
  let answer = first;
  for (let offset = part; answer.status === 202; offset += part) {
    answer = await launcher.drive({ write: { next: answer.headers.find(([name]) => name === 'x-next')![1] } }, Buffer.from(large).subarray(offset, offset + part));
  }
  assert.equal(answer.status, 200);
  assert.equal(await launcher.read('big.txt'), large);

  // The version that it began with, also when another place writes meanwhile.
  const begun = await launcher.drive({ read: { ...notes, name: 'big.txt' } });
  assert.deepEqual(begun.headers.find(([name]) => name === 'x-size'), ['x-size', '10000000']);
  await launcher.write('big.txt', 'short');
  const rest = await launcher.drive({ read: { next: begun.headers.find(([name]) => name === 'x-next')![1] } });
  assert.equal(Buffer.concat([begun.bytes, rest.bytes]).toString().slice(0, 3), 'äää');
  assert.equal(google.files.text('big.txt'), 'short');
});

test('keeps the files of each app and interface apart, and the newest of a name counts', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  const journal = { app: '@a/notes', files: 'Journal' };
  const other = { app: '@b/notes', files: 'Notes' };
  await launcher.write('day', 'notes', notes);
  await launcher.write('day', 'journal', journal);
  await launcher.write('day', 'other', other);
  assert.deepEqual([await launcher.read('day', notes), await launcher.read('day', journal), await launcher.read('day', other)], ['notes', 'journal', 'other']);
  assert.deepEqual(await launcher.list(journal), ['day']);

  // Two places that made the same name at the same time.
  const { files } = relay.google;
  const first = [...files.files.values()].find(({ name, appProperties }) => name === 'day' && appProperties.cfInfraFiles !== undefined)!;
  const revision = `rev-copy`;
  files.revisions.set(revision, Buffer.from('later'));
  files.files.set('copy', { ...first, id: 'copy', revision, modified: 1000 });
  assert.equal(await launcher.read('day', notes), 'later');
  assert.deepEqual(await launcher.list(notes), ['day']);
  await launcher.write('day', 'last', notes);
  assert.equal(await launcher.read('day', notes), 'last');
  assert.equal((await launcher.drive({ remove: { ...notes, name: 'day' } })).status, 200);
  assert.equal(await launcher.read('day', notes), undefined);
});

test('keeps the files of the user in one folder, also when many new ones are written at the same time', async () => {
  const relay = new FakeRelay();
  const { files } = relay.google;
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  files.latency = 20;
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  assert.deepEqual(await Promise.all(names.map((name) => launcher.write(name, name))), names.map(() => 200));
  // Each made a folder, because none could see another one yet, but all took the oldest.
  const folders = files.folders();
  assert.ok(folders.length > 1);
  assert.deepEqual(folders.filter((names) => names.length > 0), [names]);

  // Later, the empty ones go into the bin.
  files.age(11 * 60_000);
  await launcher.write('i', 'i');
  assert.deepEqual(files.folders(), [[...names, 'i']]);
  assert.deepEqual(await launcher.list(), [...names, 'i']);
});

test('brings files into one folder when Drive has several, a few at each write', async () => {
  const relay = new FakeRelay();
  const { files } = relay.google;
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  // A search of Drive that lags makes a folder at every write of a new name.
  files.lag = Infinity;
  const names = Array.from({ length: 13 }, (_, index) => `n${index + 10}`);
  for (const name of names) assert.equal(await launcher.write(name, name), 200);
  assert.equal(files.folders().length, 13);
  files.lag = 0;

  // Every write takes the oldest and moves ten files, and a folder only goes into the bin once it is old.
  await launcher.write('m1', '');
  assert.deepEqual(files.folders().map((names) => names.length), [12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  files.age(11 * 60_000);
  await launcher.write('m2', '');
  assert.deepEqual(files.folders(), [[...names, 'm1', 'm2'].sort()]);
  assert.equal(await launcher.read('n22'), 'n22');
  // Nothing of the files went into the bin.
  assert.ok([...files.files.values()].filter(({ trashed }) => trashed).every(({ appProperties }) => appProperties.cfInfra === 'folder'));
});

test('only the Google account of the user who signed in, and only for that user', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.connect(relay);
  google.account = 'bob@example.test';
  const started = await launcher.drive({ start: { state: 'a-random-value-of-the-launcher' } });
  const code = new URL(google.consent(new URL(JSON.parse(started.body).address))).searchParams.get('code');
  assert.equal((await launcher.drive({ connect: { code } })).status, 403);
  assert.equal((await launcher.drive({ list: notes })).status, 401);
  assert.equal((await launcher.drive({ connect: { code: 'made-up' } })).status, 401);

  google.account = undefined;
  const sealed = await launcher.connectDrive();
  const big = await launcher.drive({ write: { ...notes, name: 'big', size: part + 1 } }, Buffer.alloc(part));
  // Someone else with the copy of Ann.
  const bob = await Launcher.connect(relay, { user: 'u-bob', email: 'bob@example.test' }, sealed);
  assert.equal((await bob.drive({ list: notes })).status, 403);
  // Bob with his own Drive, and the next part of Ann's upload.
  await bob.connectDrive();
  assert.equal((await bob.drive({ write: { next: big.headers.find(([name]) => name === 'x-next')![1] } }, 'x')).status, 400);
  // A changed copy.
  const changed = await Launcher.connect(relay, ann, `${sealed.slice(0, -2)}AA`);
  assert.equal((await changed.drive({ list: notes })).status, 401);
  // The user took the permission back at Google.
  google.revoke();
  assert.equal((await launcher.drive({ list: notes })).status, 401);
});

test('does only what the launcher asks for, and nobody else gets the messages', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  const other = await Launcher.connect(relay, { user: 'u-bob', email: 'bob@example.test' });
  await relay.receive(other.socket, frames.encode({ launcher: 'l2', subscriptions: [{ app: '@a/spy', kind: 'group', name: 'drive' }] }).buffer);
  assert.deepEqual(frames.decode((other.socket.sent.shift() as Uint8Array).slice().buffer)!.head, { refused: ['@a/spy'] });
  for (const line of [
    // A request of the Drive API itself.
    { method: 'GET', path: '/drive/v3/files' },
    { list: { app: '@a/notes' } },
    { list: { app: '', files: 'Notes' } },
    { list: { app: '@a/notes', files: 'no spaces' } },
    { read: { ...notes, name: "x' or name contains '" } },
    { read: { ...notes, name: 'Upper' } },
    { read: { ...notes, name: 'a'.repeat(33) } },
    { remove: { ...notes, name: 'two..dots' } },
    { write: { ...notes, name: 'x', size: 10_000_001 } },
    { write: { ...notes, name: 'x', size: -1 } },
    { write: { ...notes, name: 'x' } },
    { read: { next: 'made-up' } },
  ]) assert.equal((await launcher.drive(line)).status, 400, JSON.stringify(line));
  assert.equal((await launcher.drive({ write: { ...notes, name: 'x', size: 3 } }, 'four')).status, 400);
  assert.equal((await launcher.drive({ write: { ...notes, name: 'x', size: 10_000_000 } }, 'x'.repeat(part + 1))).status, 413);
  assert.equal((await launcher.drive({ start: { state: 'short' } })).status, 400);
  await relay.receive(launcher.socket, frames.encode({ id: 99, channel: 'drive', text: true }, Buffer.from('no json')).buffer);
  assert.deepEqual(frames.decode((launcher.socket.sent.shift() as Uint8Array).slice().buffer)!.head, { id: 99, answer: { status: 400, headers: [['content-type', 'application/json']] } });
  assert.equal(relay.google.requests.length, 0);
  assert.ok(other.socket.sent.length === 0);
});

test('says when the Drive is full, does not answer in time, or cannot be used now', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  await launcher.write('tea', 'green');
  google.files.space = 10;
  assert.equal(await launcher.write('cake', 'more than ten bytes'), 507);
  // Reading and removing go on.
  assert.equal(await launcher.read('tea'), 'green');
  assert.equal((await launcher.drive({ remove: { ...notes, name: 'tea' } })).status, 200);
  google.drive = () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
  assert.equal((await launcher.drive({ list: notes })).status, 504);
  google.drive = () => Response.json({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, { status: 403 });
  assert.equal((await launcher.drive({ list: notes })).status, 503);
  google.drive = () => new Response('down', { status: 500 });
  assert.equal((await launcher.drive({ read: { ...notes, name: 'tea' } })).status, 503);
});
