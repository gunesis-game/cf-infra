import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { closeCodes } from '../src/relay/close-codes.ts';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { WorkerPacker } from '../src/worker-packer.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

const frames = new RelayFrames();
const ok = { status: 200, headers: [['a', 'b']] };
const hub = { app: '@a/notebook', kind: 'hub', name: 'notes' };
const group = { app: '@a/board', kind: 'group', name: 'news' };

/** A computer that is connected to the relay. */
class Peer {
  readonly relay: FakeRelay;
  readonly socket: FakeSocket;

  constructor(relay: FakeRelay, socket: FakeSocket) {
    this.relay = relay;
    this.socket = socket;
  }

  static async connect(relay: FakeRelay, user = 'u1'): Promise<Peer> {
    const headers = { 'x-identity': encodeURIComponent(JSON.stringify({ user, email: `${user}é@example.test` })) };
    const response = await relay.get('relay').fetch(new Request('https://relay.invalid/relay', { headers }));
    return new Peer(relay, (response as unknown as { socket: FakeSocket }).socket);
  }

  async say(head: object, body: string | Uint8Array = ''): Promise<void> {
    await this.relay.receive(this.socket, frames.encode(head, Buffer.from(body)).buffer);
  }

  async send(channel: string, id = 1): Promise<void> {
    await this.say({ id, channel });
  }

  /** Returns the apps that the relay refused. */
  async subscribe(launcher: string, ...subscriptions: object[]): Promise<unknown> {
    await this.say({ launcher, subscriptions });
    return (this.socket.sent.length > 0 ? this.take() as { refused: string[] } : { refused: undefined }).refused;
  }

  /** The oldest thing that came and was not taken. */
  take(): Record<string, unknown> {
    const { head, body } = frames.decode((this.socket.sent.shift() as Uint8Array).slice().buffer)!;
    return body.length > 0 ? { ...head, body: Buffer.from(body).toString() } : head;
  }

  get empty(): boolean {
    return this.socket.sent.length === 0;
  }
}

test('passes a message on with the verified user, and the answer to the one who sent it', async () => {
  const relay = new FakeRelay();
  const [notebook, ann, bob] = [await Peer.connect(relay, 'owner'), await Peer.connect(relay, 'ann'), await Peer.connect(relay, 'bob')];
  assert.deepEqual(await notebook.subscribe('launcher-1', hub), []);
  // A changed launcher claims to be someone else.
  await bob.say({ id: 1, channel: 'notes', senderApp: '@a/lobby', text: true, identity: { user: 'ann', email: 'ann' }, from: 'x' }, 'tea');
  const { from, ...message } = notebook.take();
  assert.deepEqual(message, { id: 1, channel: 'notes', senderApp: '@a/lobby', text: true, identity: { user: 'bob', email: 'bobé@example.test' }, body: 'tea' });
  assert.notEqual(from, 'x');
  assert.deepEqual(bob.take(), { id: 1, subscribers: 1 });
  await notebook.say({ to: from, id: 1, answer: ok }, 'done');
  assert.deepEqual(bob.take(), { to: from, id: 1, answer: ok, body: 'done' });
  // A user who has gone, and things that are no address.
  relay.closed(bob.socket);
  for (const to of [from, undefined, 'ann', 'launcher-1']) await ann.say({ to, id: 1, answer: ok });
  assert.ok(ann.empty && bob.empty && notebook.empty);
  // It sends in the same way, also to itself.
  await notebook.send('notes', 7);
  const own = notebook.take();
  assert.deepEqual(notebook.take(), { id: 7, subscribers: 1 });
  await notebook.say({ to: own.from, id: 7, answer: null });
  assert.equal(notebook.take().answer, null);
});

test('gives a message only to its channel, and says at once that nobody is subscribed', async () => {
  const relay = new FakeRelay();
  const [one, two, ann] = [await Peer.connect(relay, 'a'), await Peer.connect(relay, 'b'), await Peer.connect(relay, 'c')];
  // Two apps on one computer get a message of their group once, because the launcher there passes it to both.
  assert.deepEqual(await one.subscribe('l1', group, { ...group, app: '@a/other' }, hub), []);
  assert.deepEqual(await two.subscribe('l2', group), []);
  await ann.send('news');
  assert.deepEqual([one.take().channel, two.take().channel], ['news', 'news']);
  assert.deepEqual(ann.take(), { id: 1, subscribers: 2 });
  await ann.send('notes');
  assert.equal(one.take().channel, 'notes');
  assert.deepEqual(ann.take(), { id: 1, subscribers: 1 });
  await ann.send('News');
  assert.deepEqual(ann.take(), { id: 1, subscribers: 0 });
  // What a launcher says replaces what it said before.
  await one.subscribe('l1', hub);
  relay.closed(two.socket);
  await ann.send('news');
  assert.deepEqual(ann.take(), { id: 1, subscribers: 0 });
  assert.ok(one.empty && two.empty);
});

test('nobody takes a channel from an app that is subscribed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const relay = new FakeRelay();
  const [first, other, ann] = [await Peer.connect(relay, 'owner'), await Peer.connect(relay, 'owner'), await Peer.connect(relay, 'ann')];
  // The second hub on the same computer, and one of the other kind.
  assert.deepEqual(await first.subscribe('l1', hub, { ...hub, app: '@a/second' }, { ...hub, app: '@a/third', kind: 'group' }, group), ['@a/second', '@a/third']);
  // On another computer, and only for the channels where that is so.
  assert.deepEqual(await other.subscribe('l2', hub, group, { ...hub, app: '@a/free', name: 'free' }), ['@a/notebook']);
  assert.deepEqual(await other.subscribe('l2', { ...group, kind: 'hub' }, { ...hub, kind: 'group' }), ['@a/board', '@a/notebook']);
  // The same launcher has a new connection. The earlier one can still answer, and gets nothing more.
  await ann.send('notes');
  const { from } = first.take();
  ann.take();
  t.mock.timers.tick(1);
  const next = await Peer.connect(relay, 'owner');
  assert.deepEqual(await next.subscribe('l1', hub, group), []);
  for (const channel of ['notes', 'news']) {
    await ann.send(channel, 2);
    assert.equal(next.take().id, 2);
    assert.deepEqual(ann.take(), { id: 2, subscribers: 1 });
  }
  assert.ok(first.empty);
  await first.say({ to: from, id: 1, answer: ok });
  assert.equal(ann.take().id, 1);
  // As long as it says so every minute. After that, it has gone, although nobody closed the connection.
  t.mock.timers.tick(149_000);
  assert.deepEqual(await next.subscribe('l1', hub), []);
  t.mock.timers.tick(149_000);
  assert.deepEqual(await other.subscribe('l2', hub), ['@a/notebook']);
  t.mock.timers.tick(1000);
  await ann.send('notes', 3);
  assert.deepEqual(ann.take(), { id: 3, subscribers: 0 });
  assert.deepEqual(await other.subscribe('l2', hub), []);
  await ann.send('notes', 4);
  assert.equal(other.take().id, 4);
});

test('refuses the channels that Cloudflare cannot keep with a connection, and takes the others', async () => {
  const peer = await Peer.connect(new FakeRelay());
  const many = Array.from({ length: 200 }, (_, index) => ({ app: `app-${index}`, kind: 'group', name: `channel-${index}` }));
  assert.deepEqual(await peer.subscribe('l1', { app: 'long', kind: 'hub', name: '☕'.repeat(6000) }, hub), ['long']);
  const refused = await peer.subscribe('l1', ...many) as string[];
  assert.ok(refused.length > 0 && refused.length < 100, String(refused.length));
});

test('ends connections that are too old, too many or send too much', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const relay = new FakeRelay();
  const [notebook, ann] = [await Peer.connect(relay, 'owner'), await Peer.connect(relay)];
  await notebook.subscribe('l1', hub);
  // Everything counts, except answers.
  for (let count = 0; count < 2100; count++) await ann.say({ to: 'x', id: 1, answer: ok });
  for (let count = 0; count < 2000; count++) await ann.send('notes');
  assert.equal(ann.socket.code, undefined);
  await ann.send('notes');
  assert.equal(ann.socket.code, closeCodes.tooMany);

  const encoded = (head: object, size = 0) => frames.encode(head, new Uint8Array(size)).buffer;
  for (const wrong of [
    'text', new ArrayBuffer(2), new Uint8Array([255, 255, 255, 255, 1]).buffer, encoded({ id: 'x', channel: 'notes' }), encoded({ id: 1, channel: 'notes' }, 16 * 1024 * 1024),
    encoded({ subscriptions: [] }), encoded({ launcher: 'x'.repeat(101), subscriptions: [] }), encoded({ launcher: 'x', subscriptions: 'x' }),
    encoded({ launcher: 'x', subscriptions: [null] }), encoded({ launcher: 'x', subscriptions: [{ ...hub, name: 1 }] }),
  ]) {
    const { socket } = await Peer.connect(relay, 'wrong');
    await relay.receive(socket, wrong);
    assert.equal(socket.code, closeCodes.wrong);
  }

  const many: Peer[] = [];
  for (let count = 0; count < 21; count++) {
    t.mock.timers.tick(1);
    many.push(await Peer.connect(relay, 'many'));
    // The oldest, which is the only one where an app is subscribed.
    if (count === 0) await many[0].subscribe('l9', { ...hub, name: 'other' });
  }
  assert.deepEqual(many.map(({ socket }) => socket.code), [undefined, closeCodes.old, ...Array(19).fill(undefined)]);

  t.mock.timers.tick(60 * 60 * 1000);
  await many[20].send('notes');
  assert.equal(many[20].socket.code, undefined);
  t.mock.timers.tick(1);
  await many[20].send('notes');
  assert.equal(many[20].socket.code, closeCodes.old);
  // One that only listens gets nothing more, and excludes nobody.
  notebook.socket.sent.length = 0;
  const late = await Peer.connect(relay);
  await late.send('notes');
  assert.deepEqual(late.take(), { id: 1, subscribers: 0 });
  assert.ok(notebook.empty);
  assert.deepEqual(await late.subscribe('l2', hub), []);
});

test('the Worker of the relay can be packed, without a Cloudflare module', () => {
  const { main, modules } = new WorkerPacker(join(import.meta.dirname, '../src')).pack('relay');
  assert.equal(main, 'main.js');
  assert.ok(modules.has('relay.js'));
  // Nothing of the launcher or the other Worker, and no files with only types.
  assert.ok(![...modules.keys()].some((name) => /page-worker|first-answer|sent-message/.test(name)));
});
