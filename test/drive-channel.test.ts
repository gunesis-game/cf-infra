import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { ManifestEntry } from '../src/relay/manifest-entry.ts';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

const frames = new RelayFrames();
const ann = { user: 'u-ann', email: 'Ann@example.test' };
const bob = { user: 'u-bob', email: 'bob@example.test' };
const notes = { shared: false, scope: '@a/notes', files: 'Notes' };
const album = { shared: true, scope: 'family', files: 'Album' };
const step = 256 * 1024;
const part = 4 * 1024 * 1024;
const address = (content: string | Uint8Array): string => createHash('sha256').update(content).digest('hex');

/** A launcher that is connected to the relay, and talks to the channel `drive`. */
class Launcher {
  readonly relay: FakeRelay;
  readonly socket: FakeSocket;
  readonly user: string;
  #id = 0;

  constructor(relay: FakeRelay, socket: FakeSocket, user: string) {
    this.relay = relay;
    this.socket = socket;
    this.user = user;
  }

  static async connect(relay: FakeRelay, identity = ann, sealed?: string): Promise<Launcher> {
    const headers: Record<string, string> = { 'x-identity': encodeURIComponent(JSON.stringify(identity)) };
    if (sealed !== undefined) headers['x-drive'] = sealed;
    const response = await relay.get('relay').fetch(new Request('https://relay.invalid/relay', { headers }));
    return new Launcher(relay, (response as unknown as { socket: FakeSocket }).socket, identity.user);
  }

  /** One that has Drive, and follows the manifest. */
  static async ready(relay: FakeRelay, identity = ann): Promise<Launcher> {
    const launcher = await Launcher.connect(relay, identity);
    await launcher.connectDrive();
    await launcher.changes();
    return launcher;
  }

  async send(line: object, body: string | Uint8Array = ''): Promise<number> {
    const id = ++this.#id;
    const state = Buffer.concat([Buffer.from(`${JSON.stringify(line)}\n`), Buffer.from(body)]);
    await this.relay.receive(this.socket, frames.encode({ id, channel: 'drive', senderApp: 'cf-infra', text: false }, state).buffer);
    return id;
  }

  /** Takes the first message from the relay that this is true for. */
  take(wanted: (head: any) => boolean): { head: any; body: Uint8Array } | undefined {
    const index = this.socket.sent.findIndex((sent) => wanted(frames.decode((sent as Uint8Array).slice().buffer)!.head));
    return index === -1 ? undefined : frames.decode((this.socket.sent.splice(index, 1)[0] as Uint8Array).slice().buffer);
  }

  /** Returns the answer of the relay, with the body as text. */
  async drive(line: object, body: string | Uint8Array = ''): Promise<{ status: number; next?: string; body: string; bytes: Uint8Array }> {
    const id = await this.send(line, body);
    // The answer to this one, also when others run at the same time.
    const { head, body: content } = this.take((head) => head.id === id && head.answer !== undefined)!;
    const { status, headers } = head.answer as { status: number; headers: [string, string][] };
    return { status, next: headers.find(([header]) => header === 'x-next')?.[1], body: Buffer.from(content).toString(), bytes: content };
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

  /** Brings contents to Google in parts of this size. Returns the last answer. */
  async put(text: string, size = part): ReturnType<Launcher['drive']> {
    const bytes = Buffer.from(text);
    let answer = await this.drive({ put: { address: address(bytes), size: bytes.length } }, bytes.subarray(0, size));
    for (let offset = size; answer.status === 202; offset += size) answer = await this.drive({ put: { next: answer.next } }, bytes.subarray(offset, offset + size));
    return answer;
  }

  /** Returns the revision, or the status if it did not work. */
  async save(path: string, text: string, files = notes, base?: string): Promise<string | number> {
    const put = await this.put(text);
    if (put.status !== 200) return put.status;
    const saved = await this.drive({ save: { ...files, path, receipt: JSON.parse(put.body).receipt, base } });
    return saved.status === 200 ? JSON.parse(saved.body).revision : saved.status;
  }

  /** Reads what the manifest says, in parts of this size. Returns the status if it did not work. */
  async read(path: string, files = notes, contents?: string, length = part): Promise<string | number> {
    let answer = await this.drive({ read: { ...files, path, address: contents ?? (await this.entry(path, files))!.address, length } });
    const parts = [answer.bytes];
    while (answer.next !== undefined) {
      answer = await this.drive({ read: { next: answer.next, length } });
      parts.push(answer.bytes);
    }
    return answer.status === 200 ? Buffer.concat(parts).toString() : answer.status;
  }

  async changes(manifest = '', after = 0, whole = false): Promise<{ manifest: string; reset: boolean; entries: ManifestEntry[]; number: number; more: boolean }> {
    return JSON.parse((await this.drive({ changes: { manifest, after, whole } })).body);
  }

  async entry(path: string, { shared, scope, files } = notes): Promise<ManifestEntry | undefined> {
    return (await this.changes()).entries.find((one) => one.user === (shared ? '' : this.user) && one.scope === scope && one.files === files && one.path === path && one.address !== '');
  }

  async tidy(): Promise<{ missing: { address: string; size: number }[]; more: boolean }> {
    const answer = await this.drive({ tidy: {} });
    assert.equal(answer.status, 200, answer.body);
    return JSON.parse(answer.body);
  }
}

test('connects Drive after the sign-in, and keeps contents in it under their address', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.connect(relay);
  assert.equal((await launcher.drive({ check: {} })).status, 401);
  assert.equal((await launcher.put('tea')).status, 401);

  const started = await launcher.drive({ start: { state: 'a-random-value-of-the-launcher' } });
  const consent = new URL(JSON.parse(started.body).address);
  assert.equal(consent.origin + consent.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual(Object.fromEntries(consent.searchParams), {
    client_id: 'drive-client', redirect_uri: 'http://127.0.0.1:4100/drive-connected', response_type: 'code',
    scope: 'openid email https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent',
    login_hint: ann.email, state: 'a-random-value-of-the-launcher',
  });
  // Without the client secret, which only the relay has, the code is of no use.
  const code = new URL(google.consent(consent)).searchParams.get('code')!;
  const stolen = await google.fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: 'drive-client', redirect_uri: google.secrets.DRIVE_RETURN }) });
  assert.equal(stolen.status, 400);
  const connected = await launcher.drive({ connect: { code } });
  assert.equal(connected.status, 200);
  const sealed = connected.body;
  // Nothing of Google can be read in the copy.
  assert.doesNotMatch(Buffer.from(sealed, 'base64url').toString('latin1'), /g-refresh|g-access|u-ann/);


  assert.equal((await launcher.drive({ check: {} })).status, 200);
  assert.equal(await launcher.entry('tea.md'), undefined);
  const first = await launcher.save('tea.md', 'green');
  assert.equal(typeof first, 'string');
  await launcher.save('holiday/cake', '');
  assert.deepEqual([await launcher.read('tea.md'), await launcher.read('holiday/cake')], ['green', '']);
  await launcher.save('tea.md', 'black, ünd mörë');
  assert.equal(await launcher.read('tea.md'), 'black, ünd mörë');
  assert.equal((await launcher.drive({ remove: { ...notes, path: 'holiday/cake' } })).status, 200);
  assert.equal((await launcher.drive({ remove: { ...notes, path: 'holiday/cake' } })).status, 200);
  assert.equal(await launcher.entry('holiday/cake'), undefined);
  // Everything is in one folder, and no name says what it is.
  assert.deepEqual(google.files.folders(), [['green', '', 'black, ünd mörë'].map(address).sort()]);

  // The same contents again, and under another name, are not sent again.
  const puts = (): number => google.requests.filter(({ method }) => method === 'PUT').length;
  const before = puts();
  await launcher.save('tea.md', 'green');
  await launcher.save('copy.md', 'green');
  assert.equal(puts(), before);
  assert.deepEqual([await launcher.read('tea.md'), await launcher.read('copy.md')], ['green', 'green']);

  // A new connection brings the copy, and the relay renews Google's token itself.
  const next = await Launcher.connect(relay, ann, sealed);
  google.expire();
  assert.equal(await next.read('tea.md'), 'green');
  assert.equal(google.renewals, 1);
});

test('brings large contents in parts, and refuses those of another address', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.ready(relay);
  const large = 'ä'.repeat(2_500_000);
  const bytes = Buffer.from(large);
  const first = await launcher.drive({ put: { address: address(bytes), size: bytes.length } }, bytes.subarray(0, step));
  assert.equal(first.status, 202);
  assert.doesNotMatch(Buffer.from(first.next!, 'base64url').toString('latin1'), /upload|googleapis/);
  assert.equal((await launcher.drive({ put: { next: first.next } }, 'too short')).status, 400);
  // Parts can be of different sizes.
  assert.equal((await launcher.drive({ put: { next: first.next } }, bytes.subarray(step, 4 * step))).status, 202);
  assert.equal(relay.google.files.has(large), false);
  await launcher.save('big.txt', large);
  assert.equal(await launcher.read('big.txt'), large);
  assert.equal(await launcher.read('big.txt', notes, undefined, 1_000_000), large);
  assert.equal((await launcher.drive({ put: { address: address('one'), size: 3 } }, 'two')).status, 400);
  assert.equal(relay.google.files.text(address('one')), undefined);
});

test('a private file is only for its user, and its address is no key to it', async () => {
  const relay = new FakeRelay();
  const [own, other] = [await Launcher.ready(relay), await Launcher.ready(relay, bob)];
  await own.save('day', 'secret');
  // Everyone has the manifest, with the address, and nobody else gets the contents.
  const entry = (await other.changes()).entries[0];
  assert.deepEqual([entry.user, entry.path, entry.address, entry.email], [ann.user, 'day', address('secret'), '']);
  assert.equal(await other.read('day', notes, entry.address), 409);
  assert.equal(await other.read('day', { ...notes, user: ann.user } as typeof notes, entry.address), 409);
  // Naming the address is not enough to save them either: they have to be sent.
  const put = await other.drive({ put: { address: entry.address, size: entry.size } });
  assert.equal(put.status, 400);
  const receipt = JSON.parse((await own.put('secret')).body).receipt;
  assert.equal((await other.drive({ save: { ...notes, path: 'day', receipt } })).status, 400);
  assert.equal((await other.drive({ save: { ...notes, path: 'day', receipt: 'made up' } })).status, 400);
  // The same path of someone else is another file, as is that of another app or interface.
  await other.save('day', 'of bob');
  await own.save('day', 'journal', { ...notes, files: 'Journal' });
  await own.save('day', 'elsewhere', { ...notes, scope: '@b/notes' });
  assert.deepEqual([await own.read('day'), await other.read('day')], ['secret', 'of bob']);
});

test('a shared file belongs to everyone, and nobody overwrites a change that they have not seen', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const [first, second] = [await Launcher.ready(relay), await Launcher.ready(relay, bob)];
  const made = await first.save('plan.md', 'one', album) as string;
  assert.equal(await second.save('plan.md', 'two', album), 409);
  assert.equal(await second.save('plan.md', 'two', album, 'made up'), 409);
  const changed = await second.save('plan.md', 'two', album, made) as string;
  assert.equal(await first.save('plan.md', 'three', album, made), 409);
  assert.equal((await first.drive({ remove: { ...album, path: 'plan.md', base: made } })).status, 409);
  assert.equal((await first.drive({ remove: { ...album, path: 'plan.md' } })).status, 409);
  // Who saved it last keeps it, and everyone learns who that is.
  const { keeper, email } = (await first.entry('plan.md', album))!;
  assert.deepEqual([keeper, email], [bob.user, bob.email]);
  assert.ok(google.of(bob.email).has('two'));
  assert.equal(await first.read('plan.md', album), 'two');

  // The same contents again are another revision, also after the file was removed.
  const back = await first.save('plan.md', 'one', album, changed) as string;
  assert.notEqual(back, made);
  assert.equal((await second.drive({ remove: { ...album, path: 'plan.md', base: back } })).status, 200);
  assert.equal(await second.save('plan.md', 'one', album, back), 409);
  const again = await second.save('plan.md', 'one', album) as string;
  assert.equal(new Set([made, changed, back, again]).size, 4);
  // Another channel or interface has files of its own.
  assert.equal(typeof await first.save('plan.md', 'x', { ...album, scope: 'Family' }), 'string');

  // Only while one of the launchers of the keeper is connected.
  relay.closed(second.socket);
  assert.equal(await first.read('plan.md', album), 503);
});

test('every launcher has the manifest, and hears of each change before it counts as saved', async () => {
  const relay = new FakeRelay();
  const [first, second] = [await Launcher.ready(relay), await Launcher.ready(relay, bob)];
  const outside = await Launcher.connect(relay, bob);
  await first.save('a', '1');
  const { changed } = second.take((head) => head.changed !== undefined)!.head;
  assert.deepEqual([changed.entry.path, changed.entry.change], ['a', 1]);
  assert.equal(outside.take((head) => head.changed !== undefined), undefined);
  await first.save('b', '2');
  await first.save('a', '3');
  await first.drive({ remove: { ...notes, path: 'b' } });

  const all = await second.changes(changed.manifest, 1);
  assert.deepEqual([all.reset, all.more, all.number, all.entries.map(({ path, address, change }) => [path, address !== '', change])], [false, false, 4, [['a', true, 3], ['b', false, 4]]]);
  assert.deepEqual((await second.changes(changed.manifest, 4)).entries, []);
  // A copy of another manifest, or one that is ahead, starts again.
  for (const page of [await second.changes('another', 4), await second.changes(changed.manifest, 5)]) assert.deepEqual([page.reset, page.entries.length], [true, 2]);
});

test('sends a large manifest in pages, forgets removed files after a month, and has a limit for each day', async (t) => {
  const relay = new FakeRelay();
  const launcher = await Launcher.ready(relay);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const receipt = JSON.parse((await launcher.put('x')).body).receipt;
  // The relay takes 2,000 messages from one connection.
  const all = [launcher, await Launcher.ready(relay), await Launcher.ready(relay), await Launcher.ready(relay)];
  let saved = 0;
  const save = async (path: string): Promise<number> => (await all[saved++ % 4].drive({ save: { ...notes, path, receipt } })).status;
  await save('gone');
  await launcher.drive({ remove: { ...notes, path: 'gone' } });
  for (let count = 0; count < 4998; count++) assert.equal(await save(`n${count}`), 200);
  assert.equal(await save('more'), 503);
  const { manifest, ...first } = await launcher.changes();
  assert.deepEqual([first.reset, first.more, first.entries.length], [true, true, 2000]);
  const last = await launcher.changes(manifest, (await launcher.changes(manifest, first.number, true)).number, true);
  assert.deepEqual([last.more, last.number, last.entries.length], [false, 5000, 999]);

  t.mock.timers.tick(31 * 24 * 60 * 60_000);
  const later = await Launcher.ready(relay);
  assert.equal(typeof await later.save('more', 'y'), 'string');
  assert.ok(!(await later.changes(manifest, 0, true)).entries.some(({ path }) => path === 'gone'));
  // Who does not know that it was removed starts again. A later page of that does not.
  assert.equal((await later.changes(manifest, 1)).reset, true);
  assert.equal((await later.changes(manifest, 1, true)).reset, false);
  assert.equal((await later.changes(manifest, 2)).reset, false);
  relay.storage.sql.databaseSize = 2_500_000_001;
  assert.equal(await later.save('most', 'y'), 507);
});

test('finds who has contents, and lets the two launchers connect', async () => {
  const relay = new FakeRelay();
  const [first, second, third] = [await Launcher.ready(relay), await Launcher.ready(relay, bob), await Launcher.ready(relay)];
  await first.save('photo', 'pixels', album);
  await first.save('day', 'secret');
  const shared = { ...album, path: 'photo', address: address('pixels') };
  const asked = (launcher: Launcher): any => {
    const message = launcher.take((head) => head.channel === 'drive');
    return message && { ...message.head, ...JSON.parse(Buffer.from(message.body).toString()) };
  };

  const id = await second.send({ who: shared });
  assert.deepEqual(second.take((head) => head.id === id)!.head, { id, subscribers: 2 });
  const who = asked(first);
  // Not who asks.
  assert.deepEqual([who.who, who.identity], [shared.address, undefined]);
  assert.ok(asked(third));
  // Not one that did not work before.
  const without = await second.send({ who: { ...shared, not: [who.place] } });
  assert.equal(second.take((head) => head.id === without)!.head.subscribers, 1);
  assert.deepEqual([asked(first), asked(third).who], [undefined, shared.address]);

  await second.send({ offer: { ...shared, place: who.place, sdp: 'how to reach bob' } });
  const offer = asked(first);
  assert.deepEqual([offer.offer, offer.sdp], [shared.address, 'how to reach bob']);
  await relay.receive(first.socket, frames.encode({ to: offer.from, id: offer.id, answer: { status: 200, headers: [] } }, Buffer.from('how to reach ann')).buffer);
  assert.equal(Buffer.from(second.take((head) => head.answer?.status === 200)!.body).toString(), 'how to reach ann');

  // A private file only comes from the launchers of its user, and only that user can ask for it.
  const own = { ...notes, path: 'day', address: address('secret') };
  await third.send({ who: own });
  assert.equal(asked(first).who, own.address);
  assert.equal(asked(second), undefined);
  assert.equal((await second.drive({ who: own })).status, 409);
  assert.equal((await second.drive({ offer: { ...own, place: who.place, sdp: 'x' } })).status, 409);
  // Not other contents than those of the file, nor a launcher that may not have them.
  assert.equal((await second.drive({ who: { ...shared, address: own.address } })).status, 409);
  await second.send({ who: shared });
  const place = asked(first).place;
  relay.closed(first.socket);
  const nobody = await second.send({ offer: { ...shared, place, sdp: 'x' } });
  assert.equal(second.take((head) => head.id === nobody)!.head.subscribers, 0);
});

test('puts contents that no file has into the bin, says what is missing, and writes the backup', async () => {
  const relay = new FakeRelay();
  const { files } = relay.google;
  const [first, second] = [await Launcher.ready(relay), await Launcher.ready(relay, bob)];
  const revision = await first.save('plan', 'one', album) as string;
  await first.save('day', 'mine');
  await first.save('old', 'gone');
  await first.drive({ remove: { ...notes, path: 'old' } });
  await second.save('plan', 'two', album, revision);
  // Not yet, because new contents can be of a file that is being saved.
  await first.tidy();
  assert.ok(files.has('one'));
  files.age(61 * 60_000);
  assert.deepEqual(await first.tidy(), { missing: [], more: false });
  assert.deepEqual(['one', 'mine', 'gone'].map((text) => files.has(text)), [false, true, false]);
  assert.ok(relay.google.of(bob.email).has('two'));

  // Only the files that this user keeps, in a file that is only written when it changed.
  const backup = JSON.parse(files.text('manifest')!);
  assert.deepEqual(backup.files.map(({ path, address }: ManifestEntry) => [path, address]), [['day', address('mine')]]);
  const writes = (): number => relay.google.requests.filter(({ url }) => url.includes('uploadType=media')).length;
  const before = writes();
  await first.tidy();
  assert.equal(writes(), before);
  assert.deepEqual(files.folders(), [[address('mine'), 'manifest'].sort()]);

  // The user deleted or changed it in Google Drive.
  files.overwrite(address('mine'), 'mime');
  assert.deepEqual((await first.tidy()).missing, [{ address: address('mine'), size: 4 }]);
  await first.put('mine');
  assert.equal(await first.read('day'), 'mine');
  assert.deepEqual((await first.tidy()).missing, []);
  // Many go over several messages.
  for (let count = 0; count < 13; count++) await first.save('many', `many ${count}`);
  files.age(61 * 60_000);
  assert.deepEqual([(await first.tidy()).more, (await first.tidy()).more], [true, false]);
  assert.equal(await first.read('many'), 'many 12');
});

test('reads only the rows of the file in question, however many files there are', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.ready(relay);
  await launcher.save('day', 'mine');
  assert.equal(await launcher.read('day'), 'mine');
  await launcher.tidy();
  const plans = [...relay.storage.sql.plans];
  const used = (start: string): string[] => plans.filter(([query]) => query.startsWith(start)).map(([, plan]) => plan);
  // Tidying does this for each file.
  assert.deepEqual(used('UPDATE'), ['SEARCH entries USING INDEX entries_kept (keeper=? AND address=?)']);
  assert.deepEqual(used('SELECT drive'), ['SEARCH entries USING PRIMARY KEY (user=? AND scope=? AND files=? AND path=?)']);
  // Everything of one user, a few times for each tidying.
  assert.match(plans.find(([query]) => query.includes('WHERE keeper = ? ORDER'))![1], /^SEARCH entries USING INDEX entries_kept \(keeper=\?\)/);
});

test('keeps everything in one folder, also when many are saved at the same time', async () => {
  const relay = new FakeRelay();
  const { files } = relay.google;
  const launcher = await Launcher.ready(relay);
  files.latency = 20;
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  assert.ok((await Promise.all(names.map((name) => launcher.save(name, name)))).every((revision) => typeof revision === 'string'));
  // Each made a folder, because none could see another one yet, but all took the oldest.
  assert.ok(files.folders().length > 1);
  assert.deepEqual(files.folders().filter((names) => names.length > 0), [names.map(address).sort()]);
  // Later, the empty ones go into the bin.
  files.age(11 * 60_000);
  await launcher.save('i', 'i');
  assert.deepEqual(files.folders(), [[...names, 'i'].map(address).sort()]);
});

test('brings contents into one folder when Drive has several, a few at each save', async () => {
  const relay = new FakeRelay();
  const { files } = relay.google;
  const launcher = await Launcher.ready(relay);
  // A search of Drive that lags makes a folder every time.
  files.lag = Infinity;
  const names = Array.from({ length: 13 }, (_, index) => `n${index + 10}`);
  for (const name of names) await launcher.save(name, name);
  assert.equal(files.folders().length, 13);
  files.lag = 0;
  await launcher.save('m1', 'm1');
  assert.deepEqual(files.folders().map((names) => names.length), [12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  files.age(11 * 60_000);
  await launcher.save('m2', 'm2');
  assert.deepEqual(files.folders(), [[...names, 'm1', 'm2'].map(address).sort()]);
  assert.equal(await launcher.read('n22'), 'n22');
});

test('only the Google account of the user who signed in, and only for that user', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.connect(relay);
  google.account = bob.email;
  const started = await launcher.drive({ start: { state: 'a-random-value-of-the-launcher' } });
  const code = new URL(google.consent(new URL(JSON.parse(started.body).address))).searchParams.get('code');
  assert.equal((await launcher.drive({ connect: { code } })).status, 403);
  assert.equal((await launcher.drive({ check: {} })).status, 401);
  assert.equal((await launcher.drive({ connect: { code: 'made-up' } })).status, 401);

  google.account = undefined;
  const sealed = await launcher.connectDrive();
  const big = await launcher.drive({ put: { address: address('x'), size: step + 1 } }, Buffer.alloc(step));
  // Someone else with the copy of Ann.
  const other = await Launcher.connect(relay, bob, sealed);
  assert.equal((await other.drive({ check: {} })).status, 403);
  // Bob with his own Drive, and the next part of Ann's upload.
  await other.connectDrive();
  assert.equal((await other.drive({ put: { next: big.next } }, 'x')).status, 400);
  // A changed copy.
  const changed = await Launcher.connect(relay, ann, `${sealed.slice(0, -2)}AA`);
  assert.equal((await changed.drive({ check: {} })).status, 401);
  // The user took the permission back at Google.
  google.revoke();
  assert.equal((await launcher.drive({ check: {} })).status, 401);
});

test('does only what the launcher asks for, and nobody else gets the messages', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.ready(relay);
  const other = await Launcher.connect(relay, bob);
  await relay.receive(other.socket, frames.encode({ launcher: 'l2', subscriptions: [{ app: '@a/spy', kind: 'group', name: 'drive' }] }).buffer);
  assert.deepEqual(frames.decode((other.socket.sent.shift() as Uint8Array).slice().buffer)!.head, { refused: ['@a/spy'] });
  const { receipt } = JSON.parse((await launcher.put('x')).body);
  const before = relay.google.requests.length;
  for (const line of [
    // A request of the Drive API itself.
    { method: 'GET', path: '/drive/v3/files' },
    {},
    { save: { ...notes, receipt } },
    { save: { ...notes, path: 'x' } },
    { save: { ...notes, path: 'x', receipt, base: 1 } },
    { save: { ...notes, path: 'Upper', receipt } },
    { save: { ...notes, path: 'a'.repeat(33), receipt } },
    { save: { ...notes, path: 'a//b', receipt } },
    { save: { ...notes, path: 'a/', receipt } },
    { save: { ...notes, path: '../a', receipt } },
    { save: { ...notes, files: 'no spaces', path: 'x', receipt } },
    { save: { ...notes, scope: '', path: 'x', receipt } },
    { save: { scope: 'family', files: 'Album', path: 'x', receipt } },
    { remove: { ...notes, path: 'two..dots' } },
    { put: { address: 'x', size: 1 } },
    { put: { address: address('x'), size: -1 } },
    { put: { next: 'made-up' } },
    { read: { next: receipt } },
    { changes: {} },
    { start: { state: 'short' } },
  ]) assert.equal((await launcher.drive(line)).status, 400, JSON.stringify(line));
  assert.equal((await launcher.drive({ save: { ...notes, path: `${'a/'.repeat(1000)}a`, receipt } })).status, 507);
  assert.equal((await launcher.drive({ put: { address: address('x'), size: 10_000_000 } }, 'x'.repeat(part + 1))).status, 413);
  await relay.receive(launcher.socket, frames.encode({ id: 999, channel: 'drive', text: true }, Buffer.from('no json')).buffer);
  assert.equal(launcher.take((head) => head.id === 999)!.head.answer.status, 400);
  assert.equal(relay.google.requests.length, before);
  assert.equal(other.socket.sent.length, 0);
});

test('says when the Drive is full, does not answer in time, or cannot be used now', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.ready(relay);
  await launcher.save('tea', 'green');
  google.files.space = 10;
  assert.equal(await launcher.save('cake', 'more than ten bytes'), 507);
  assert.equal(await launcher.entry('cake'), undefined);
  // Reading and removing go on.
  assert.equal(await launcher.read('tea'), 'green');
  google.drive = () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
  assert.equal((await launcher.drive({ check: {} })).status, 504);
  google.drive = () => Response.json({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, { status: 403 });
  assert.equal((await launcher.drive({ check: {} })).status, 503);
  google.drive = () => new Response('down', { status: 500 });
  assert.equal(await launcher.read('tea'), 503);
  assert.equal((await launcher.drive({ remove: { ...notes, path: 'tea' } })).status, 200);
});
