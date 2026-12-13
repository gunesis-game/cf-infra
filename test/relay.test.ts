import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { closeCodes } from '../src/relay/close-codes.ts';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { WorkerPacker } from '../src/worker-packer.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

const frames = new RelayFrames();
const keys = () => generateKeyPairSync('ed25519');
const read = (message: unknown) => {
  const { head, body } = frames.decode((message as Uint8Array).slice().buffer)!;
  return { ...head, body: Buffer.from(body).toString() };
};

async function connect(relay: FakeRelay, user = 'u1'): Promise<FakeSocket> {
  const headers = { 'x-identity': encodeURIComponent(JSON.stringify({ user, email: `${user}é@example.test` })) };
  const response = await relay.get('relay').fetch(new Request('https://relay.invalid/relay', { headers }));
  return (response as unknown as { socket: FakeSocket }).socket;
}

/** Asks to be the host, and returns what has to be signed. */
async function claim(relay: FakeRelay, socket: FakeSocket): Promise<string> {
  await relay.receive(socket, '{"host":true}');
  return JSON.parse(socket.sent.pop() as string).prove;
}

const proof = (nonce: string, key: KeyObject) => JSON.stringify({ proof: sign(null, Buffer.from(`cf-infra host ${nonce}`), key).toString('base64url') });

async function prove(relay: FakeRelay, socket: FakeSocket, key: KeyObject): Promise<void> {
  const nonce = await claim(relay, socket);
  await relay.receive(socket, proof(nonce, key));
}

async function start(): Promise<{ relay: FakeRelay; key: KeyObject; host: FakeSocket }> {
  const relay = new FakeRelay();
  const { publicKey, privateKey: key } = keys();
  relay.hostKey = publicKey.export({ format: 'jwk' }).x!;
  const host = await connect(relay, 'owner');
  await prove(relay, host, key);
  assert.deepEqual(JSON.parse(host.sent.pop() as string), { host: true });
  return { relay, key, host };
}

const ask = (head: object = {}, body = '') => frames.encode({ id: 1, app: '@a/lobby', ...head }, Buffer.from(body)).buffer;

test('passes a request to the host with the verified user, and the answer to the one who asked', async () => {
  const { relay, host } = await start();
  const [ann, bob] = [await connect(relay, 'ann'), await connect(relay, 'bob')];
  // A changed launcher claims to be someone else.
  await relay.receive(bob, ask({ identity: { user: 'ann', email: 'ann' }, from: 'x', name: 'Orders' }, 'tea'));
  const { from, ...question } = read(host.sent.pop()) as Record<string, unknown>;
  assert.deepEqual(question, { id: 1, app: '@a/lobby', name: 'Orders', identity: { user: 'bob', email: 'bobé@example.test' }, body: 'tea' });
  assert.notEqual(from, 'x');
  await relay.receive(host, frames.encode({ to: from, id: 1, status: 200, headers: [['a', 'b']] }, Buffer.from('done')).buffer);
  assert.deepEqual(read(bob.sent.pop()), { id: 1, status: 200, headers: [['a', 'b']], body: 'done' });
  assert.deepEqual(ann.sent, []);
  // A user who has gone, and things that are no address.
  relay.closed(bob);
  for (const to of [from, 'host', undefined, 'user:ann']) await relay.receive(host, frames.encode({ to, id: 1, status: 200, headers: [] }).buffer);
  assert.deepEqual([ann.sent, bob.sent, host.sent], [[], [], []]);
});

test('says at once that there is no host', async () => {
  const { relay, host } = await start();
  relay.closed(host);
  const ann = await connect(relay);
  await relay.receive(ann, ask());
  assert.deepEqual(read(ann.sent.pop()), { id: 1, status: 503, headers: [], body: '' });
});

test('only the computer with the key becomes the host', async () => {
  const { relay, key, host } = await start();
  const refused = (socket: FakeSocket): void => {
    assert.deepEqual(JSON.parse(socket.sent.pop() as string), { host: false });
    // Its apps still use the connection.
    assert.equal(socket.code, undefined);
  };
  const stranger = await connect(relay, 'mallory');
  await prove(relay, stranger, keys().privateKey);
  refused(stranger);
  // An old proof is worth nothing, for another connection and for the same one.
  const other = await connect(relay);
  const nonce = await claim(relay, other);
  await claim(relay, stranger);
  await relay.receive(stranger, proof(nonce, key));
  refused(stranger);
  await relay.receive(stranger, proof(nonce, key));
  assert.equal(stranger.code, closeCodes.wrong);
  // One that answers requests without being the host. Nobody gets that.
  const [ann, liar] = [await connect(relay, 'ann'), await connect(relay, 'liar')];
  await relay.receive(ann, ask());
  const { from } = read(host.sent.pop()) as unknown as { from: string };
  await relay.receive(liar, frames.encode({ to: from, id: 1, status: 200, headers: [] }).buffer);
  assert.deepEqual([ann.sent, host.sent, other.sent], [[], [], []]);

  // Without a key, nobody is the host.
  relay.hostKey = '';
  await prove(relay, other, key);
  refused(other);
});

test('the host that connected last takes over, and the earlier connection goes on for its apps', async () => {
  const { relay, key, host } = await start();
  const next = await connect(relay);
  const ann = await connect(relay);
  await relay.receive(ann, ask());
  assert.equal(host.sent.length, 1);
  host.sent.pop();
  await prove(relay, next, key);
  assert.deepEqual(JSON.parse(next.sent.pop() as string), { host: true });
  assert.deepEqual(JSON.parse(host.sent.pop() as string), { host: false });
  await relay.receive(host, ask({ id: 2 }));
  assert.equal((read(next.sent.pop()) as unknown as { id: number }).id, 2);
  assert.deepEqual([host.code, host.sent], [undefined, []]);
});

test('the host asks over its own connection, and does not count as one of the connections of its user', async () => {
  const { relay, host } = await start();
  await relay.receive(host, ask({ id: 7 }, 'tea'));
  const { from, body } = read(host.sent.pop()) as Record<string, unknown>;
  assert.equal(body, 'tea');
  await relay.receive(host, frames.encode({ to: from, id: 7, status: 200, headers: [] }, Buffer.from('done')).buffer);
  assert.deepEqual(read(host.sent.pop()), { id: 7, status: 200, headers: [], body: 'done' });
  await relay.receive(host, 'ping');
  assert.equal(host.sent.pop(), 'pong');
  for (let count = 0; count < 6; count++) await connect(relay, 'owner');
  assert.equal(host.code, undefined);
  // Its answers have no limit of their own, but its requests do.
  for (let count = 0; count < 2100; count++) await relay.receive(host, frames.encode({ to: 'x', id: 1, status: 200, headers: [] }).buffer);
  assert.equal(host.code, undefined);
  for (let count = 0; host.code === undefined; count++) {
    assert.ok(count < 2000);
    await relay.receive(host, ask());
  }
  assert.equal(host.code, closeCodes.tooMany);
});

test('ends connections that are too old, too many or send too much', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { relay, host } = await start();
  const ann = await connect(relay);
  await relay.receive(ann, ask({}, 'x'.repeat(1024 * 1024)));
  assert.equal((read(ann.sent.pop()) as unknown as { status: number }).status, 413);
  assert.equal(host.sent.length, 0);
  const { from } = await relay.receive(ann, ask()).then(() => read(host.sent.pop()) as unknown as { from: string });
  await relay.receive(host, frames.encode({ to: from, id: 1, status: 200, headers: [] }, new Uint8Array(17 * 1024 * 1024)).buffer);
  assert.deepEqual(read(ann.sent.pop()), { id: 1, status: 503, headers: [], body: '' });

  for (let count = 2; count < 2000; count++) await relay.receive(ann, ask());
  assert.equal(ann.code, undefined);
  await relay.receive(ann, ask());
  assert.equal(ann.code, closeCodes.tooMany);

  for (const wrong of ['text', new ArrayBuffer(2), new Uint8Array([255, 255, 255, 255, 1]).buffer, ask({ id: 'x' })]) {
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
  const late = await connect(relay);
  await relay.receive(many[5], ask());
  assert.equal(many[5].code, undefined);
  t.mock.timers.tick(1);
  await relay.receive(many[5], ask());
  assert.equal(many[5].code, closeCodes.old);
  // The host as well, also if it only listens.
  await relay.receive(late, ask());
  assert.equal(host.code, closeCodes.old);
  assert.equal((read(late.sent.pop()) as unknown as { status: number }).status, 503);
});

test('the Worker of the relay can be packed, without a Cloudflare module', () => {
  const { main, modules } = new WorkerPacker(join(import.meta.dirname, '../src')).pack('relay');
  assert.equal(main, 'code/relay/main.ts.js');
  assert.ok(modules.has('code/relay/relay.ts.js'));
  assert.ok(![...modules.keys()].some((name) => name.includes('launcher') || name.includes('/worker/')));
});
