import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeCodes } from '../src/relay/close-codes.ts';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { PageWorker } from '../src/worker/page-worker.ts';
import type { AccessTokens } from '../src/worker/access-tokens.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

const day = 24 * 60 * 60 * 1000;
let users = 0;

const connect = async (relay: FakeRelay): Promise<{ status: number; socket: FakeSocket }> =>
  await worker(relay).fetch(new Request('https://apps.test/relay', { headers: { upgrade: 'websocket', 'cf-access-jwt-assertion': 'x' } })) as unknown as { status: number; socket: FakeSocket };
/** Another user each time, with a Worker that asks the relay each time. */
const worker = (relay: FakeRelay): PageWorker => new PageWorker({ identity: async () => ({ user: `u${++users}`, email: 'ann@example.test' }) } as unknown as AccessTokens, relay);
const send = (relay: FakeRelay, socket: FakeSocket) => relay.receive(socket, new RelayFrames().encode({ to: 'x', id: 1, answer: null }).buffer);

test('messages cause no calls to the storage', async () => {
  const relay = new FakeRelay();
  const { kv } = relay.storage;
  const ann = (await connect(relay)).socket;
  assert.deepEqual([kv.reads, kv.writes], [1, 1]);
  const bob = (await connect(relay)).socket;
  for (let count = 0; count < 500; count++) await send(relay, count % 2 ? ann : bob);
  relay.closed(ann);
  for (let count = 0; count < 500; count++) await send(relay, bob);
  assert.deepEqual([kv.reads, kv.writes], [1, 1]);
  // Only when the last one closes.
  relay.closed(bob);
  assert.deepEqual([kv.reads, kv.writes], [1, 2]);
  assert.equal((kv.get('used') as { used: number }).used, 1040);
});

test('counts everything, whichever connections close, and starts again every day', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 13, 23, 30) });
  const relay = new FakeRelay();
  relay.limit = 1000;
  let used = 0;
  const open: FakeSocket[] = [];
  for (let round = 0; ; round++) {
    const { status, socket } = await connect(relay);
    if (status !== 101) break;
    used += 20;
    open.push(socket);
    for (let count = 0; count < round % 7; count++) {
      await send(relay, socket);
      if (socket.code === undefined) used++;
    }
    // Sometimes the first, sometimes the last, sometimes all, and one that the relay closes itself.
    if (round % 5 === 1) relay.closed(open.shift()!);
    if (round % 5 === 3) {
      await relay.receive(open[0], 'wrong');
      used++;
      // Messages that were on the way, and then Cloudflare says that it was closed.
      await send(relay, open[0]);
      used++;
      relay.closed(open.shift()!);
    }
    if (round % 5 === 4) for (const one of open.splice(0)) relay.closed(one);
  }
  assert.ok(used > 980 && used <= 1000, String(used));
  assert.equal((relay.storage.kv.get('used') as { used: number }).used, used);
  t.mock.timers.tick(30 * 60 * 1000);
  const next = (await connect(relay)).socket;
  await send(relay, next);
  relay.closed(next);
  assert.equal((relay.storage.kv.get('used') as { used: number }).used, 21);
});

test('refuses connections when the count cannot be read or saved', async (t) => {
  t.mock.method(console, 'error', () => {});
  const relay = new FakeRelay();
  relay.storage.kv.broken = true;
  assert.equal((await connect(relay)).status, 429);
  relay.storage.kv.broken = false;
  assert.equal((await connect(relay)).status, 101);
});

test('the relay closes every connection at the limit, and opens the next day', async (t) => {
  const told = t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 13, 12) });
  const relay = new FakeRelay();
  relay.limit = 100;
  const tokens = { identity: async () => ({ user: 'u1', email: 'ann@example.test' }) } as unknown as AccessTokens;
  const worker = new PageWorker(tokens, relay);
  const connect = async (): Promise<{ status: number; socket: FakeSocket }> =>
    await worker.fetch(new Request('https://apps.test/relay', { headers: { upgrade: 'websocket', 'cf-access-jwt-assertion': 'x' } })) as unknown as { status: number; socket: FakeSocket };
  const [ann, silent, waiting] = [(await connect()).socket, (await connect()).socket, (await connect()).socket];
  for (let count = 0; ann.code === undefined; count++) {
    assert.ok(count <= 40);
    await relay.receive(ann, new RelayFrames().encode({ id: 1 }).buffer);
  }
  assert.deepEqual([ann, silent, waiting].map(({ code }) => code), Array(3).fill(closeCodes.full));
  assert.equal(told.mock.callCount(), 1);

  const before = relay.counted.connections;
  for (let count = 0; count < 10; count++) assert.equal((await connect()).status, 429);
  // The Worker asks the relay once, and then not for ten minutes.
  assert.equal(relay.counted.connections, before + 1);
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal((await connect()).status, 429);
  assert.equal(relay.counted.connections, before + 2);
  t.mock.timers.tick(day / 2);
  assert.equal((await connect()).status, 101);
});
