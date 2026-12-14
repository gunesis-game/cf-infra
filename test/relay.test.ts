import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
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

const answer = (to: unknown, id = 1, body: Uint8Array = new Uint8Array(), headers: [string, string][] = []) => frames.encode({ to, id, status: 200, headers }, body).buffer;
const ask = (head: object = {}, body = '') => frames.encode({ id: 1, app: '@a/lobby', ...head }, Buffer.from(body)).buffer;
const nonce = (socket: FakeSocket): string => JSON.parse(socket.sent.shift() as string).prove;
const proof = (text: string, { publicKey, privateKey }: ReturnType<typeof keys>) =>
  JSON.stringify({ computer: publicKey.export({ format: 'jwk' }).x, proof: sign(null, Buffer.from(`cf-infra ${text}`), privateKey).toString('base64url') });

/** A computer that connects and says which one it is, as every launcher does. */
async function computer(relay: FakeRelay, user?: string, pair = keys()): Promise<FakeSocket> {
  const socket = await connect(relay, user);
  await relay.receive(socket, proof(nonce(socket), pair));
  assert.deepEqual(socket.sent.splice(0), ['ready']);
  return socket;
}

/** A relay with the computer that gets the questions. */
async function start() {
  const relay = new FakeRelay();
  const pair = keys();
  relay.centralComputer = pair.publicKey.export({ format: 'jwk' }).x!;
  return { relay, pair, central: await computer(relay, 'owner', pair) };
}

test('passes a question on with the verified user, and the answer to the one who asked', async () => {
  const { relay, central } = await start();
  const [ann, bob] = [await computer(relay, 'ann'), await computer(relay, 'bob')];
  // A changed launcher claims to be someone else.
  await relay.receive(bob, ask({ identity: { user: 'ann', email: 'ann' }, from: 'x', name: 'Orders' }, 'tea'));
  const { from, ...question } = read(central.sent.pop()) as Record<string, unknown>;
  assert.deepEqual(question, { id: 1, app: '@a/lobby', name: 'Orders', identity: { user: 'bob', email: 'bobé@example.test' }, body: 'tea' });
  assert.notEqual(from, 'x');
  await relay.receive(central, answer(from, 1, Buffer.from('done'), [['a', 'b']]));
  assert.deepEqual(read(bob.sent.pop()), { to: from, id: 1, status: 200, headers: [['a', 'b']], body: 'done' });
  // A user who has gone, and things that are no address. The key of a computer is public, so it is none either.
  relay.closed(bob);
  for (const to of [from, undefined, 'ann', relay.centralComputer]) await relay.receive(ann, answer(to));
  assert.deepEqual([ann.sent, bob.sent, central.sent], [[], [], []]);
  // It asks in the same way, and then answers itself.
  await relay.receive(central, ask({ id: 7 }));
  await relay.receive(central, answer((read(central.sent.pop()) as Record<string, unknown>).from, 7));
  assert.equal((read(central.sent.pop()) as Record<string, unknown>).id, 7);
});

test('says at once that nobody answers', async () => {
  const { relay, central } = await start();
  relay.closed(central);
  const ann = await computer(relay);
  await relay.receive(ann, ask());
  assert.deepEqual(read(ann.sent.pop()), { id: 1, status: 503, headers: [], body: '' });
  // Also as long as no computer was chosen.
  relay.centralComputer = '';
  await connect(relay);
  await relay.receive(ann, ask());
  assert.equal((read(ann.sent.pop()) as Record<string, unknown>).status, 503);
});

test('a computer has to prove which one it is', async () => {
  const { relay, pair, central } = await start();
  const chosen = relay.centralComputer;
  const forged = (text: string) => JSON.stringify({ ...JSON.parse(proof(text, keys())), computer: chosen });
  const old = nonce(await connect(relay));
  for (const wrong of [forged, () => proof(old, pair), () => '{"computer":"x","proof":"x"}', () => 'null']) {
    const socket = await connect(relay);
    await relay.receive(socket, wrong(nonce(socket)));
    assert.equal(socket.code, closeCodes.wrong);
  }
  // Only once for each connection.
  const twice = await connect(relay);
  const text = nonce(twice);
  await relay.receive(twice, proof(text, keys()));
  await relay.receive(twice, proof(text, pair));
  assert.equal(twice.code, closeCodes.wrong);
  const ann = await computer(relay, 'ann');
  await relay.receive(ann, ask());
  assert.equal(central.sent.length, 1);
});

test('questions go to the newest connection of a computer, and the earlier one can still answer', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { relay, pair, central } = await start();
  const ann = await computer(relay, 'ann');
  await relay.receive(ann, ask({ id: 1 }));
  t.mock.timers.tick(1);
  const next = await computer(relay, 'owner', pair);
  await relay.receive(ann, ask({ id: 2 }));
  const [first, second] = [central, next].map(({ sent }) => read(sent.pop()) as Record<string, unknown>);
  assert.deepEqual([first.id, second.id], [1, 2]);
  await relay.receive(central, answer(first.from, 1));
  assert.equal((read(ann.sent.pop()) as Record<string, unknown>).id, 1);
});

test('ends connections that are too old, too many or send too much', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { relay, central } = await start();
  const ann = await computer(relay);
  await relay.receive(ann, 'ping');
  assert.equal(ann.sent.pop(), 'pong');
  // Everything counts, except answers.
  for (let count = 0; count < 2100; count++) await relay.receive(ann, answer('x'));
  for (let count = 2; count < 2000; count++) await relay.receive(ann, ask());
  assert.equal(ann.code, undefined);
  await relay.receive(ann, ask());
  assert.equal(ann.code, closeCodes.tooMany);

  for (const wrong of ['text', new ArrayBuffer(2), new Uint8Array([255, 255, 255, 255, 1]).buffer, ask({ id: 'x' }), ask({}, 'x'.repeat(16 * 1024 * 1024))]) {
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
  const late = await computer(relay);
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
