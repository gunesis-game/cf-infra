import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { LogFile } from '../../src/launcher/log-file.ts';
import { RelayConnection } from '../../src/launcher/relay-connection.ts';
import type { SignIn } from '../../src/launcher/sign-in.ts';
import type { Subscribers } from '../../src/launcher/subscribers.ts';
import type { Subscription } from '../../src/relay/subscription.ts';
import { TestSocket } from './test-socket.ts';

const minute = 60_000;
const ok = { status: 200, headers: [] };
const notes: Subscription = { app: '@a/notebook', kind: 'hub', name: 'notes' };

/** A launcher with a relay and a clock that the test controls. */
class Scene {
  user: string | undefined = 'u1';
  /** Whether the relay can be reached. */
  reachable = true;
  readonly sockets: TestSocket[] = [];
  /** The messages from other computers that wait for `resolve()`. */
  readonly given: PromiseWithResolvers<void>[] = [];
  readonly states: unknown[] = [];
  readonly #list: Subscription[] = [];
  readonly connection: RelayConnection;
  readonly #t: TestContext;
  #launcher: unknown;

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

  /** An app sends a message. Nothing has answered yet. Its status becomes what went wrong if there is no answer. */
  async send(): Promise<{ status: Promise<number | string | undefined>; id: number }> {
    const status = this.connection.send('notes', '@a/lobby', 'x').then((answer) => answer?.status, (error: Error) => error.message);
    await this.settle();
    return { status, id: (this.last?.take().at(-1) as { id: number })?.id };
  }

  /** An app sends a message, and gets an answer. */
  async good(): Promise<void> {
    const { status, id } = await this.send();
    this.last.pass({ id, subscribers: 1 });
    this.last.pass({ id, answer: ok });
    assert.equal(await status, 200);
  }

  /** Now these are subscribed here. */
  async subscribe(...list: Subscription[]): Promise<void> {
    this.#list.splice(0, Infinity, ...list);
    const deliver = async (_message: unknown, state: unknown) => {
      this.states.push(state);
      this.given.push(Promise.withResolvers());
      await this.given.at(-1)!.promise;
      return { ...ok, body: new Uint8Array() };
    };
    const refuse = (apps: string[]) => void this.#list.splice(0, Infinity, ...this.#list.filter(({ app }) => !apps.includes(app)));
    this.connection.subscribe({ list: this.#list, deliver, refuse } as unknown as Subscribers);
    await this.settle();
  }

  /** Minutes in which the relay reacts to the message that finds out whether the connection works. */
  async minutes(count: number): Promise<void> {
    for (; count > 0; count--) {
      // From the same launcher on every connection, and nothing else.
      for (const { launcher, ...rest } of this.last.take() as Record<string, unknown>[]) {
        assert.equal(launcher, this.#launcher ??= launcher);
        assert.match(launcher as string, /^[\w-]{36}$/);
        assert.deepEqual(rest, { subscriptions: [notes] });
      }
      this.last.pass({ refused: [] });
      await this.pass(minute);
    }
  }
}

test('uses one connection, and closes it when nobody uses it', async (t) => {
  const scene = new Scene(t);
  const [first, second] = [await scene.send(), await scene.send()];
  scene.last.pass({ id: second.id, answer: ok });
  scene.last.pass({ id: first.id, answer: { status: 404, headers: [] } });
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
  const waiting = await scene.send();
  await scene.pass(1);
  // Not while an app waits for an answer.
  await scene.good();
  assert.equal(scene.sockets.length, 1);
  scene.last.pass({ id: waiting.id, answer: ok });
  assert.equal(await waiting.status, 200);
  await scene.good();
  assert.equal(scene.sockets.length, 2);
  assert.ok(!scene.sockets[0].open);
  await scene.pass(minute);
  scene.user = 'u2';
  await scene.good();
  assert.equal(scene.sockets.length, 3);
  scene.user = undefined;
  assert.equal(await (await scene.send()).status, 'nobody is signed in');
});

test('says why when no answer comes, and does not use a dead connection again', async (t) => {
  const scene = new Scene(t);
  const silent = await scene.send();
  await scene.pass(10_000);
  assert.equal(await silent.status, 'it took too long');
  assert.ok(!scene.last.open);
  await scene.good();
  // If anything else comes, only that answer is late.
  const late = await scene.send();
  await scene.good();
  await scene.pass(10_000);
  assert.equal(await late.status, 'it took too long');
  assert.ok(scene.last.open);
  // The connection ends while a message waits.
  const ended = await scene.send();
  scene.last.end();
  assert.equal(await ended.status, 'the connection ended');
  assert.equal(scene.sockets.length, 2);
  // Without the network, it does not try for every message.
  scene.reachable = false;
  for (let count = 0; count < 5; count++) assert.notEqual(await (await scene.send()).status, 200);
  assert.equal(scene.sockets.length, 3);
  scene.reachable = true;
  await scene.pass(5000);
  await scene.good();
});

test('limits how much the apps send in an hour', async (t) => {
  const scene = new Scene(t);
  for (let count = 0; count < 2000; count++) await scene.good();
  assert.match(String(await (await scene.send()).status), /more than 2000 messages/);
  assert.deepEqual(scene.last.take(), []);
  await scene.pass(60 * minute);
  await scene.good();
});

test('notices a dead connection while something here is subscribed, and tries less often while nothing works', async (t) => {
  const scene = new Scene(t);
  await scene.subscribe(notes);
  // It stays open, also if no app here sends.
  await scene.minutes(15);
  assert.equal(scene.sockets.length, 1);
  await scene.pass(10_000);
  assert.ok(!scene.sockets[0].open);
  assert.equal(scene.sockets.length, 2);
  scene.last.pass({ refused: [] });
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

test('sends and answers over one WebSocket', async (t) => {
  const scene = new Scene(t);
  // An app sent something before the one that is subscribed started.
  const own = await scene.send();
  await scene.subscribe(notes);
  assert.equal(scene.last.take().length, 1);
  scene.last.pass({ from: 'me', id: own.id, channel: 'notes', text: true }, '\uFEFFtea ☕');
  scene.given[0].resolve();
  await scene.settle();
  assert.deepEqual(scene.states, ['\uFEFFtea ☕']);
  assert.deepEqual(scene.last.take(), [{ to: 'me', id: own.id, answer: ok }]);
  scene.last.pass({ id: own.id, answer: ok });
  assert.equal(await own.status, 200);
  // If it fails, that is said at once.
  scene.last.pass({ from: 'ann', id: 1, channel: 'notes', text: false }, 'x');
  scene.given[1].reject(new Error());
  await scene.settle();
  assert.deepEqual(scene.states[1], new Uint8Array([120]));
  assert.deepEqual(scene.last.take(), [{ to: 'ann', id: 1, answer: null }]);
  // The relay hears that nothing is subscribed any more. Then it is open only while apps send.
  await scene.subscribe();
  assert.deepEqual((scene.last.take()[0] as { subscriptions: unknown }).subscriptions, []);
  scene.last.pass({ refused: [] });
  await scene.pass(9 * minute);
  assert.deepEqual(scene.last.take(), []);
  assert.ok(scene.last.open);
  await scene.pass(minute);
  assert.ok(!scene.last.open);
  await scene.pass(60 * minute);
  assert.equal(scene.sockets.length, 1);
});

test('takes the first answer of a group, and knows when there is none', async (t) => {
  const scene = new Scene(t);
  const outcome = async (subscribers: number, ...answers: (object | null)[]) => {
    const { status, id } = await scene.send();
    scene.last.pass({ id, subscribers });
    for (const answer of answers) scene.last.pass({ id, answer });
    return status;
  };
  assert.equal(await outcome(0), undefined);
  assert.equal(await outcome(3, null, { status: 404, headers: [] }, ok), 404);
  assert.equal(await outcome(2, null, null), 'every subscriber failed or stopped');
  // One that failed is not enough to know that.
  const waiting = outcome(2, null);
  await scene.settle();
  await scene.pass(10_000);
  assert.equal(await waiting, 'it took too long');
});

test('renews the WebSocket without losing an answer', async (t) => {
  const scene = new Scene(t);
  await scene.subscribe(notes);
  await scene.minutes(49);
  scene.last.pass({ from: 'ann', id: 5, channel: 'notes' });
  await scene.settle();
  // Not while something here answers.
  await scene.minutes(1);
  assert.equal(scene.sockets.length, 1);
  scene.last.take();
  scene.given[0].resolve();
  await scene.settle();
  assert.deepEqual(scene.last.take(), [{ to: 'ann', id: 5, answer: ok }]);
  scene.last.pass({ refused: [] });
  await scene.pass(minute);
  assert.equal(scene.sockets.length, 2);
  assert.deepEqual(scene.sockets.map(({ open }) => open), [false, true]);
  // If it ends before the answer, that goes over the next one.
  scene.last.pass({ from: 'bob', id: 6, channel: 'notes' });
  await scene.pass(5000);
  scene.last.end();
  await scene.settle();
  assert.equal(scene.sockets.length, 3);
  scene.last.take();
  scene.given[1].resolve();
  await scene.settle();
  assert.deepEqual(scene.last.take(), [{ to: 'bob', id: 6, answer: ok }]);
});

test('does not ask again for a channel that the relay refused', async (t) => {
  const scene = new Scene(t);
  const news: Subscription = { app: '@a/board', kind: 'group', name: 'news' };
  await scene.subscribe(notes, news);
  scene.last.take();
  scene.last.pass({ refused: [notes.app] });
  await scene.pass(minute);
  assert.deepEqual((scene.last.take()[0] as { subscriptions: unknown }).subscriptions, [news]);
  scene.last.pass({ refused: [news.app] });
  await scene.pass(minute);
  assert.ok(!scene.last.open);
  await scene.pass(60 * minute);
  assert.equal(scene.sockets.length, 1);
});
