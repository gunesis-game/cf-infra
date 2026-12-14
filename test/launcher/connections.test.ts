import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { ComputerKey } from '../../src/launcher/computer-key.ts';
import type { LogFile } from '../../src/launcher/log-file.ts';
import { RelayClient } from '../../src/launcher/relay-client.ts';
import type { SignIn } from '../../src/launcher/sign-in.ts';
import { TestSocket } from './test-socket.ts';

const minute = 60_000;
const question = { app: '@a/lobby', version: '1.0.0', name: 'Orders', method: 'GET', url: 'http://x/', headers: [] as [string, string][] };

/** A launcher with a relay and a clock that the test controls. */
class Scene {
  user: string | undefined = 'u1';
  /** Whether the relay can be reached, and takes this computer as the host. */
  reachable = true;
  accepts = true;
  readonly sockets: TestSocket[] = [];
  readonly lines: string[] = [];
  /** The requests for the host that wait for `resolve()`. */
  readonly given: PromiseWithResolvers<void>[] = [];
  readonly client: RelayClient;
  readonly #t: TestContext;

  constructor(t: TestContext) {
    this.#t = t;
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
    const signIn = { identity: async () => this.user && { user: this.user, email: 'x' }, token: async () => 'token' };
    const key = { prove: (nonce: string) => `signed ${nonce}` };
    this.client = new RelayClient(() => this.#open(), signIn as unknown as SignIn, key as unknown as ComputerKey, { line: (text: string) => this.lines.push(text) } as unknown as LogFile);
  }

  get last(): TestSocket {
    return this.sockets.at(-1)!;
  }

  #open(): WebSocket {
    const socket = new TestSocket();
    this.sockets.push(socket);
    queueMicrotask(() => {
      if (!this.reachable) return socket.end();
      socket.dispatchEvent(new Event('open'));
      if (socket.take()[0] !== '{"host":true}') return;
      socket.say('{"prove":"n"}');
      assert.deepEqual(socket.take(), ['{"proof":"signed n"}']);
      socket.say(JSON.stringify({ host: this.accepts }));
    });
    return socket as unknown as WebSocket;
  }

  /** Lets everything happen that does not wait for a timer. */
  async settle(): Promise<void> {
    for (let count = 0; count < 50; count++) await Promise.resolve();
  }

  async pass(time: number): Promise<void> {
    this.#t.mock.timers.tick(time);
    await this.settle();
  }

  /** An app asks for data. Nothing has answered yet. */
  async ask(): Promise<{ status: Promise<number>; id: number }> {
    const status = this.client.ask(question, new Uint8Array()).then((answer) => answer.status);
    await this.settle();
    return { status, id: (this.last?.take().at(-1) as { id: number })?.id };
  }

  /** An app asks for data, and gets it. */
  async good(): Promise<void> {
    const { status, id } = await this.ask();
    this.last.pass({ id, status: 200, headers: [] });
    assert.equal(await status, 200);
  }

  async serve(): Promise<void> {
    this.client.serve(this.#answer);
    await this.settle();
  }

  readonly #answer = async () => {
    this.given.push(Promise.withResolvers());
    await this.given.at(-1)!.promise;
    return { status: 200, headers: [], body: new Uint8Array() };
  };

  /** Minutes in which the relay answers the host. */
  async minutes(count: number): Promise<void> {
    for (; count > 0; count--) {
      assert.deepEqual(this.last.take(), ['ping']);
      this.last.say('pong');
      await this.pass(minute);
    }
  }
}

test('uses one connection, and closes it when nobody uses it', async (t) => {
  const scene = new Scene(t);
  const [first, second] = [await scene.ask(), await scene.ask()];
  scene.last.pass({ id: second.id, status: 200, headers: [] });
  scene.last.pass({ id: first.id, status: 404, headers: [] });
  assert.deepEqual([await first.status, await second.status], [404, 200]);
  await scene.pass(9 * minute);
  await scene.good();
  await scene.pass(9 * minute);
  assert.ok(scene.last.open);
  await scene.pass(minute);
  assert.ok(!scene.last.open);
  await scene.good();
  assert.equal(scene.sockets.length, 2);
});

test('takes a new connection before the relay ends the old one, and for another user', async (t) => {
  const scene = new Scene(t);
  for (let count = 0; count < 10; count++) {
    await scene.good();
    await scene.pass(5 * minute - (count === 9 ? 1 : 0));
  }
  const waiting = await scene.ask();
  assert.equal(scene.sockets.length, 1);
  await scene.pass(1);
  await scene.good();
  assert.equal(scene.sockets.length, 2);
  // The old one is closed after its last answer.
  const [old] = scene.sockets;
  assert.ok(old.open);
  old.pass({ id: waiting.id, status: 200, headers: [] });
  assert.equal(await waiting.status, 200);
  assert.ok(!old.open);
  await scene.pass(minute);
  scene.user = 'u2';
  await scene.good();
  assert.equal(scene.sockets.length, 3);
  scene.user = undefined;
  assert.equal(await (await scene.ask()).status, 503);
});

test('answers 503 when no answer comes, and does not use a dead connection again', async (t) => {
  const scene = new Scene(t);
  const silent = await scene.ask();
  await scene.pass(10_000);
  assert.equal(await silent.status, 503);
  assert.ok(!scene.last.open);
  await scene.good();
  // If anything else comes, only that answer is late.
  const late = await scene.ask();
  await scene.good();
  await scene.pass(10_000);
  assert.equal(await late.status, 503);
  assert.ok(scene.last.open);
  // The connection ends while a request waits.
  const ended = await scene.ask();
  scene.last.end();
  assert.equal(await ended.status, 503);
  assert.equal(scene.sockets.length, 2);
  // Without the network, it does not try for every request.
  scene.reachable = false;
  for (let count = 0; count < 5; count++) assert.equal(await (await scene.ask()).status, 503);
  assert.equal(scene.sockets.length, 3);
  scene.reachable = true;
  await scene.pass(5000);
  await scene.good();
});

test('limits how much the apps ask in an hour', async (t) => {
  const scene = new Scene(t);
  for (let count = 0; count < 2000; count++) await scene.good();
  assert.equal(await (await scene.ask()).status, 503);
  assert.deepEqual(scene.last.take(), []);
  await scene.pass(60 * minute);
  await scene.good();
});

test('the host notices a dead connection, and tries less often while nothing works', async (t) => {
  const scene = new Scene(t);
  await scene.serve();
  // It stays open, also if no app here uses it.
  await scene.minutes(15);
  assert.equal(scene.sockets.length, 1);
  await scene.pass(10_000);
  assert.ok(!scene.sockets[0].open);
  assert.equal(scene.sockets.length, 2);
  await scene.minutes(1);
  scene.reachable = false;
  scene.last.end();
  const before = scene.sockets.length;
  for (let count = 0; count < 24 * 60 * 12; count++) await scene.pass(5000);
  // In a whole day. Each attempt that arrives costs a request.
  assert.ok(scene.sockets.length - before < 300, String(scene.sockets.length - before));
  scene.reachable = true;
  await scene.pass(5 * minute);
  assert.ok(scene.last.open);
  // A relay that ends each connection at once is no better than one that cannot be reached.
  const opened = scene.sockets.length;
  for (let count = 0; count < 60 * 12; count++) {
    scene.last.end();
    await scene.pass(5000);
  }
  assert.ok(scene.sockets.length - opened < 25, String(scene.sockets.length - opened));
});

test('the host asks and answers over one connection', async (t) => {
  const scene = new Scene(t);
  // An app used its data before the central app started.
  const first = await scene.ask();
  await scene.pass(1000);
  await scene.serve();
  await scene.serve();
  assert.equal(scene.sockets.length, 2);
  scene.sockets[0].pass({ id: first.id, status: 200, headers: [] });
  assert.equal(await first.status, 200);
  assert.ok(!scene.sockets[0].open);
  const own = await scene.ask();
  scene.last.pass({ from: 'me', id: own.id });
  scene.given[0].resolve();
  await scene.settle();
  assert.deepEqual(scene.last.take(), [{ to: 'me', id: own.id, status: 200, headers: [] }]);
  scene.last.pass({ id: own.id, status: 200, headers: [] });
  assert.equal(await own.status, 200);
  assert.equal(scene.sockets.length, 2);
  // Without the central app, it is open only while apps use it.
  scene.client.serve(undefined);
  assert.ok(!scene.last.open);
  await scene.pass(60 * minute);
  assert.equal(scene.sockets.length, 2);
  await scene.good();
  await scene.pass(10 * minute);
  assert.ok(!scene.last.open);
  assert.equal(scene.sockets.length, 3);
});

test('the host that stops while it connects does not stay the host', async (t) => {
  const scene = new Scene(t);
  const ready = scene.serve();
  while (scene.sockets.length === 0) await Promise.resolve();
  scene.client.serve(undefined);
  await ready;
  assert.ok(!scene.last.open);
  await scene.pass(60 * minute);
  assert.equal(scene.sockets.length, 1);
});

test('the host renews its connection without losing an answer', async (t) => {
  const scene = new Scene(t);
  await scene.serve();
  await scene.minutes(49);
  const [old] = scene.sockets;
  old.pass({ from: 'ann', id: 5 });
  assert.equal(scene.sockets.length, 1);
  await scene.minutes(1);
  assert.equal(scene.sockets.length, 2);
  // The relay says this to the earlier one. It means nothing.
  old.say('{"host":false}');
  assert.ok(!old.open);
  scene.last.take();
  scene.given[0].resolve();
  await scene.settle();
  assert.deepEqual(scene.last.take(), [{ to: 'ann', id: 5, status: 200, headers: [] }]);
});

test('the host stops when another computer takes over, and its apps go on', async (t) => {
  const scene = new Scene(t);
  scene.accepts = false;
  await scene.serve();
  // Not recognised. The relay ends all connections when it gets another key, and then it tries again.
  await scene.minutes(2);
  assert.equal(scene.sockets.length, 1);
  scene.accepts = true;
  scene.last.end();
  await scene.settle();
  assert.equal(scene.sockets.length, 2);
  await scene.good();
  scene.last.say('{"host":false}');
  scene.last.say('pong');
  await scene.pass(minute);
  assert.ok(!scene.last.open);
  await scene.serve();
  await scene.good();
  await scene.pass(60 * minute);
  assert.equal(scene.sockets.length, 3);
  assert.ok(!scene.last.open);
  assert.ok(scene.lines.includes('another computer became the host'));
});
