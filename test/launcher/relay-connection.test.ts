import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { LogFile } from '../../src/launcher/log-file.ts';
import type { QuestionAnswerer } from '../../src/launcher/question-answerer.ts';
import { RelayConnection } from '../../src/launcher/relay-connection.ts';
import type { SignIn } from '../../src/launcher/sign-in.ts';
import { TestSocket } from './test-socket.ts';

const minute = 60_000;
const question = { app: '@a/lobby', version: '1.0.0', name: 'Orders', method: 'GET', url: 'http://x/', headers: [] as [string, string][] };

/** A launcher with a relay and a clock that the test controls. */
class Scene {
  user: string | undefined = 'u1';
  /** Whether the relay can be reached. */
  reachable = true;
  readonly sockets: TestSocket[] = [];
  /** The questions from other computers that wait for `resolve()`. */
  readonly given: PromiseWithResolvers<void>[] = [];
  readonly connection: RelayConnection;
  readonly #t: TestContext;
  #text: unknown;

  constructor(t: TestContext) {
    this.#t = t;
    t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
    const signIn = { identity: async () => this.user && { user: this.user, email: 'x' }, token: async () => 'token' };
    this.connection = new RelayConnection(() => this.#open(), signIn as unknown as SignIn, { line() {} } as unknown as LogFile);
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
    const status = this.connection.ask(question, new Uint8Array()).then((answer) => answer.status);
    await this.settle();
    return { status, id: (this.last?.take().at(-1) as { id: number })?.id };
  }

  /** An app asks for data, and gets it. */
  async good(): Promise<void> {
    const { status, id } = await this.ask();
    this.last.pass({ id, status: 200, headers: [] });
    assert.equal(await status, 200);
  }

  /** An app that answers questions starts or stops here. */
  async answers(starts: boolean): Promise<void> {
    const answer = async () => {
      this.given.push(Promise.withResolvers());
      await this.given.at(-1)!.promise;
      return { status: 200, headers: [], body: new Uint8Array() };
    };
    if (starts) this.connection.answerWith({ answer } as unknown as QuestionAnswerer);
    else this.connection.answerWith(undefined);
    await this.settle();
  }

  /** Minutes in which the relay reacts to the message that finds out whether the connection works. */
  async minutes(count: number): Promise<void> {
    for (; count > 0; count--) {
      const texts = this.last.take();
      // The same text on every connection, and nothing else.
      assert.equal(new Set([...texts, this.#text ??= texts[0]]).size, 1);
      assert.match(this.#text as string, /^[\w-]{36}$/);
      this.last.say('answering');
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

test('opens a new WebSocket before the relay ends an old one, and for another user', async (t) => {
  const scene = new Scene(t);
  for (let count = 0; count < 10; count++) {
    await scene.good();
    await scene.pass(5 * minute - (count === 9 ? 1 : 0));
  }
  const waiting = await scene.ask();
  await scene.pass(1);
  // Not while an app waits for an answer.
  await scene.good();
  assert.equal(scene.sockets.length, 1);
  scene.last.pass({ id: waiting.id, status: 200, headers: [] });
  assert.equal(await waiting.status, 200);
  await scene.good();
  assert.equal(scene.sockets.length, 2);
  assert.ok(!scene.sockets[0].open);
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

test('notices a dead connection while something here answers, and tries less often while nothing works', async (t) => {
  const scene = new Scene(t);
  await scene.answers(true);
  // It stays open, also if no app here asks.
  await scene.minutes(15);
  assert.equal(scene.sockets.length, 1);
  await scene.pass(10_000);
  assert.ok(!scene.sockets[0].open);
  assert.equal(scene.sockets.length, 2);
  scene.last.say('answering');
  await scene.pass(minute);
  scene.reachable = false;
  scene.last.end();
  await scene.settle();
  const before = scene.sockets.length;
  for (let count = 0; count < 24 * 60 * 12; count++) await scene.pass(5000);
  // In a whole day. Each attempt that arrives costs a request.
  assert.ok(scene.sockets.length - before < 300, String(scene.sockets.length - before));
  scene.reachable = true;
  await scene.pass(6 * minute);
  assert.ok(scene.last.open);
  // A relay that ends each connection at once is no better than one that cannot be reached.
  const opened = scene.sockets.length;
  for (let count = 0; count < 60 * 12; count++) {
    scene.last.end();
    await scene.pass(5000);
  }
  assert.ok(scene.sockets.length - opened < 25, String(scene.sockets.length - opened));
});

test('asks and answers over one WebSocket', async (t) => {
  const scene = new Scene(t);
  // An app asked before the one that answers started.
  const own = await scene.ask();
  await scene.answers(true);
  assert.equal(scene.last.take().length, 1);
  scene.last.pass({ from: 'me', id: own.id });
  scene.given[0].resolve();
  await scene.settle();
  assert.deepEqual(scene.last.take(), [{ to: 'me', id: own.id, status: 200, headers: [] }]);
  scene.last.pass({ id: own.id, status: 200, headers: [] });
  assert.equal(await own.status, 200);
  // Then it is open only while apps ask, and nothing here answers.
  await scene.answers(false);
  scene.last.pass({ from: 'ann', id: 1 });
  await scene.settle();
  assert.equal((scene.last.take()[0] as { status: number }).status, 503);
  await scene.pass(9 * minute);
  assert.ok(scene.last.open);
  await scene.pass(minute);
  assert.ok(!scene.last.open);
  await scene.pass(60 * minute);
  assert.equal(scene.sockets.length, 1);
});

test('renews the WebSocket without losing an answer', async (t) => {
  const scene = new Scene(t);
  await scene.answers(true);
  await scene.minutes(49);
  scene.last.pass({ from: 'ann', id: 5 });
  await scene.settle();
  // Not while something here answers.
  await scene.minutes(1);
  assert.equal(scene.sockets.length, 1);
  scene.last.take();
  scene.given[0].resolve();
  await scene.settle();
  assert.deepEqual(scene.last.take(), [{ to: 'ann', id: 5, status: 200, headers: [] }]);
  scene.last.say('answering');
  await scene.pass(minute);
  assert.equal(scene.sockets.length, 2);
  assert.deepEqual(scene.sockets.map(({ open }) => open), [false, true]);
  // If it ends before the answer, that goes over the next one.
  scene.last.pass({ from: 'bob', id: 6 });
  await scene.pass(5000);
  scene.last.end();
  await scene.settle();
  assert.equal(scene.sockets.length, 3);
  scene.last.take();
  scene.given[1].resolve();
  await scene.settle();
  assert.deepEqual(scene.last.take(), [{ to: 'bob', id: 6, status: 200, headers: [] }]);
});

test('stops answering when an app on another computer does already', async (t) => {
  const scene = new Scene(t);
  await scene.answers(true);
  scene.last.take();
  scene.last.say('taken');
  await scene.good();
  await scene.pass(9 * minute);
  assert.deepEqual(scene.last.take(), []);
  await scene.pass(minute);
  assert.ok(!scene.last.open);
  await scene.pass(60 * minute);
  assert.equal(scene.sockets.length, 1);
});
