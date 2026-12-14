import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { closeCodes } from '../src/relay/close-codes.ts';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { WorkerPacker } from '../src/worker-packer.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

const frames = new RelayFrames();
const read = (message: unknown) => {
  const { head, body } = frames.decode((message as Uint8Array).slice().buffer)!;
  return { ...head, body: Buffer.from(body).toString() };
};

async function connect(relay: FakeRelay, user = 'u1'): Promise<FakeSocket> {
  const headers = { 'x-identity': encodeURIComponent(JSON.stringify({ user, email: `${user}é@example.test` })) };
  const response = await relay.get('relay').fetch(new Request('https://relay.invalid/relay', { headers }));
  return (response as unknown as { socket: FakeSocket }).socket;
}

const answer = (to: unknown, id = 1, body: Uint8Array = new Uint8Array(), headers: [string, string][] = []) => frames.encode({ to, id, status: 200, headers }, body).buffer;
const ask = (head: object = {}, body = '') => frames.encode({ id: 1, app: '@a/lobby', ...head }, Buffer.from(body)).buffer;

/** A relay with a computer where an app runs that answers. */
async function start() {
  const relay = new FakeRelay();
  const central = await connect(relay, 'owner');
  await relay.receive(central, 'launcher-1');
  assert.equal(central.sent.pop(), 'answering');
  return { relay, central };
}

test('passes a question on with the verified user, and the answer to the one who asked', async () => {
  const { relay, central } = await start();
  const [ann, bob] = [await connect(relay, 'ann'), await connect(relay, 'bob')];
  // A changed launcher claims to be someone else.
  await relay.receive(bob, ask({ identity: { user: 'ann', email: 'ann' }, from: 'x', name: 'Orders' }, 'tea'));
  const { from, ...question } = read(central.sent.pop()) as Record<string, unknown>;
  assert.deepEqual(question, { id: 1, app: '@a/lobby', name: 'Orders', identity: { user: 'bob', email: 'bobé@example.test' }, body: 'tea' });
  assert.notEqual(from, 'x');
  await relay.receive(central, answer(from, 1, Buffer.from('done'), [['a', 'b']]));
  assert.deepEqual(read(bob.sent.pop()), { to: from, id: 1, status: 200, headers: [['a', 'b']], body: 'done' });
  // A user who has gone, and things that are no address.
  relay.closed(bob);
  for (const to of [from, undefined, 'ann', 'launcher-1']) await relay.receive(ann, answer(to));
  assert.deepEqual([ann.sent, bob.sent, central.sent], [[], [], []]);
  // It asks in the same way, and then answers itself.
  await relay.receive(central, ask({ id: 7 }));
  await relay.receive(central, answer((read(central.sent.pop()) as Record<string, unknown>).from, 7));
  assert.equal((read(central.sent.pop()) as Record<string, unknown>).id, 7);
});

test('says at once that nobody answers', async () => {
  const { relay, central } = await start();
  relay.closed(central);
  const ann = await connect(relay);
  await relay.receive(ann, ask());
  assert.deepEqual(read(ann.sent.pop()), { id: 1, status: 503, headers: [], body: '' });
});

test('nobody takes the questions from an app that runs', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { relay, central } = await start();
  const [ann, other] = [await connect(relay, 'ann'), await connect(relay, 'owner')];
  await relay.receive(other, 'launcher-2');
  assert.equal(other.sent.pop(), 'taken');
  await relay.receive(ann, ask({ id: 1 }));
  const first = read(central.sent.pop()) as Record<string, unknown>;
  // The same launcher has a new connection. The earlier one can still answer.
  t.mock.timers.tick(1);
  const next = await connect(relay, 'owner');
  await relay.receive(next, 'launcher-1');
  assert.equal(next.sent.pop(), 'answering');
  await relay.receive(ann, ask({ id: 2 }));
  assert.equal((read(next.sent.pop()) as Record<string, unknown>).id, 2);
  await relay.receive(central, answer(first.from, 1));
  assert.equal((read(ann.sent.pop()) as Record<string, unknown>).id, 1);
  // As long as it says so every minute. After that, it has gone, although nobody closed the connection.
  t.mock.timers.tick(149_000);
  await relay.receive(next, 'launcher-1');
  assert.equal(next.sent.pop(), 'answering');
  t.mock.timers.tick(149_000);
  await relay.receive(other, 'launcher-2');
  assert.equal(other.sent.pop(), 'taken');
  t.mock.timers.tick(1000);
  await relay.receive(ann, ask({ id: 3 }));
  assert.equal((read(ann.sent.pop()) as Record<string, unknown>).status, 503);
  await relay.receive(other, 'launcher-2');
  await relay.receive(ann, ask({ id: 4 }));
  assert.equal((read(other.sent.pop()) as Record<string, unknown>).id, 4);
});

test('ends connections that are too old, too many or send too much', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { relay, central } = await start();
  const ann = await connect(relay);
  // Everything counts, except answers.
  for (let count = 0; count < 2100; count++) await relay.receive(ann, answer('x'));
  for (let count = 0; count < 2000; count++) await relay.receive(ann, ask());
  assert.equal(ann.code, undefined);
  await relay.receive(ann, ask());
  assert.equal(ann.code, closeCodes.tooMany);

  for (const wrong of ['x'.repeat(101), new ArrayBuffer(2), new Uint8Array([255, 255, 255, 255, 1]).buffer, ask({ id: 'x' }), ask({}, 'x'.repeat(16 * 1024 * 1024))]) {
    const socket = await connect(relay, 'wrong');
    await relay.receive(socket, wrong);
    assert.equal(socket.code, closeCodes.wrong);
  }

  const many: FakeSocket[] = [];
  for (let count = 0; count < 6; count++) {
    t.mock.timers.tick(1);
    many.push(await connect(relay, 'many'));
  }
  assert.deepEqual(many.map(({ code }) => code), [closeCodes.old, ...Array(5).fill(undefined)]);

  t.mock.timers.tick(60 * 60 * 1000);
  await relay.receive(many[5], ask());
  assert.equal(many[5].code, undefined);
  t.mock.timers.tick(1);
  await relay.receive(many[5], ask());
  assert.equal(many[5].code, closeCodes.old);
  // One that only listens gets nothing more.
  central.sent.length = 0;
  const late = await connect(relay);
  await relay.receive(late, ask());
  assert.equal((read(late.sent.pop()) as unknown as { status: number }).status, 503);
  assert.deepEqual(central.sent, []);
});

test('the Worker of the relay can be packed, without a Cloudflare module', () => {
  const { main, modules } = new WorkerPacker(join(import.meta.dirname, '../src')).pack('relay');
  assert.equal(main, 'main.js');
  assert.ok(modules.has('relay.js'));
  assert.ok(![...modules.keys()].some((name) => name.includes('page-worker')));
});
