import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeCodes } from '../src/relay/close-codes.ts';
import { DailyCount } from '../src/relay/daily-count.ts';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { PageWorker } from '../src/worker/page-worker.ts';
import type { AccessTokens } from '../src/worker/access-tokens.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';
import { FakeStorage } from './fake-storage.ts';

const day = 24 * 60 * 60 * 1000;

test('never counts less than was used, and starts again every day', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 13, 23, 59, 59) });
  const storage = new FakeStorage();
  let used = 0;
  // Removed from memory after one, two, three… messages.
  let full = false;
  for (let size = 1; !full; size++) {
    const count = new DailyCount(storage, 1000);
    for (let index = 0; index < size && !full; index++) {
      if (count.take(1)) used++;
      else full = true;
    }
    assert.ok((storage.get('used') as { used: number }).used >= used);
  }
  assert.ok(used > 500 && used <= 1000, String(used));
  const late = new DailyCount(storage, 1000);
  assert.equal(late.take(1), false);
  assert.equal(new DailyCount(storage, 1000).take(1), false);
  t.mock.timers.tick(1000);
  for (const count of [late, new DailyCount(storage, 1000)]) assert.equal(count.take(20), true);
});

test('saves seldom while the relay is busy, and wastes little while it is not', () => {
  const busy = new FakeStorage();
  const count = new DailyCount(busy, 16_100 * 20);
  let used = 0;
  while (count.take(1)) used++;
  assert.equal(used, 16_100 * 20);
  // Cloudflare's free plan has 100,000 a day.
  assert.ok(busy.writes < 5100, String(busy.writes));
  // The host's message every minute, with the relay removed from memory each time.
  const quiet = new FakeStorage();
  for (let minute = 0; minute < 24 * 60; minute++) assert.ok(new DailyCount(quiet, 16_100 * 20).take(1));
  assert.equal((quiet.get('used') as { used: number }).used, 24 * 60 * 5);
});

test('refuses everything when the count cannot be read', (t) => {
  t.mock.method(console, 'error', () => {});
  const storage = new FakeStorage();
  storage.broken = true;
  const count = new DailyCount(storage, 1000);
  assert.equal(count.take(1), false);
  storage.broken = false;
  assert.equal(count.take(1), true);
});

test('the relay closes every connection at the limit, and opens the next day', async (t) => {
  const told = t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 13, 12) });
  const relay = new FakeRelay();
  relay.limit = 100;
  const tokens = { identity: async () => ({ user: 'u1', email: 'ann@example.test' }) } as unknown as AccessTokens;
  const worker = new PageWorker(tokens, relay);
  const connect = async (path = '/relay', through = worker): Promise<{ status: number; socket: FakeSocket }> =>
    await through.fetch(new Request(`https://apps.test${path}`, { headers: { upgrade: 'websocket', 'cf-access-jwt-assertion': 'x' } })) as unknown as { status: number; socket: FakeSocket };
  const [ann, silent, waiting] = [(await connect()).socket, (await connect()).socket, (await connect('/relay/host')).socket];
  for (let count = 0; ann.code === undefined; count++) {
    assert.ok(count < 40);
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
