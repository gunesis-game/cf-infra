import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { RelayConnection } from '../../src/launcher/relay-connection.ts';
import { RelayFrames } from '../../src/relay/relay-frames.ts';
import { TestLinks } from './test-links.ts';

const frames = new RelayFrames();
const minute = 60_000;
const read = (message: unknown) => frames.decode((message as Uint8Array).slice().buffer)!.head;
const question = { app: '@a/lobby', version: '1.0.0', name: 'Orders', method: 'GET', url: 'http://x/', headers: [] };

function client(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const links = new TestLinks();
  const connection = new RelayConnection(links.real, () => assert.fail('nothing to prove'), () => assert.fail('nothing to answer'), links.log);
  const ask = async () => {
    const answer = connection.ask(question, new Uint8Array());
    await links.settle();
    return { answer };
  };
  const reply = (link = links.last, status = 200) => link.receive(frames.encode({ id: read(link.sent.at(-1)).id, status, headers: [] }));
  const good = async (): Promise<void> => {
    const { answer } = await ask();
    reply();
    assert.equal((await answer).status, 200);
  };
  return { links, ask, reply, good };
}

test('uses one connection, and closes it when nobody uses it', async (t) => {
  const { links, ask, reply, good } = client(t);
  const [first, second] = [await ask(), await ask()];
  reply();
  assert.equal((await second.answer).status, 200);
  links.last.receive(frames.encode({ id: read(links.last.sent[0]).id, status: 404, headers: [] }));
  assert.equal((await first.answer).status, 404);
  assert.equal(links.opened.length, 1);
  t.mock.timers.tick(9 * minute);
  await good();
  t.mock.timers.tick(9 * minute);
  assert.ok(links.last.open);
  t.mock.timers.tick(minute);
  assert.ok(!links.last.open);
  await good();
  assert.equal(links.opened.length, 2);
});

test('takes a new connection before the relay ends the old one, and for another user', async (t) => {
  const { links, ask, reply, good } = client(t);
  await good();
  for (let count = 0; count < 49; count++) {
    t.mock.timers.tick(minute);
    await good();
  }
  assert.equal(links.opened.length, 1);
  const waiting = await ask();
  const old = links.last;
  t.mock.timers.tick(minute - 50_001);
  links.name = 'u2';
  await good();
  assert.equal(links.opened.length, 2);
  // The old one is closed after its last answer.
  assert.ok(old.open);
  reply(old);
  assert.equal((await waiting.answer).status, 200);
  assert.ok(!old.open);
  for (let count = 0; count < 50; count++) {
    t.mock.timers.tick(minute);
    await good();
  }
  assert.equal(links.opened.length, 3);
  links.name = undefined;
  assert.equal((await (await ask()).answer).status, 503);
});

test('answers 503 when no answer comes, and does not use that connection again', async (t) => {
  const { links, ask, good } = client(t);
  const { answer } = await ask();
  t.mock.timers.tick(10_000);
  assert.equal((await answer).status, 503);
  assert.ok(!links.last.open);
  await good();
  assert.equal(links.opened.length, 2);
  // The connection ends while a request waits.
  const ended = await ask();
  links.last.end(1006);
  assert.equal((await ended.answer).status, 503);
  // Without the network, it does not try for every request.
  links.broken = true;
  for (let count = 0; count < 5; count++) assert.equal((await (await ask()).answer).status, 503);
  assert.equal(links.attempts, 3);
  links.broken = false;
  t.mock.timers.tick(5000);
  await good();
});

test('limits how much the apps ask in an hour', async (t) => {
  const { links, ask, good } = client(t);
  for (let count = 0; count < 2000; count++) await good();
  assert.equal((await (await ask()).answer).status, 503);
  assert.equal(links.opened.flatMap(({ sent }) => sent).length, 2000);
  t.mock.timers.tick(60 * minute);
  await good();
});

async function host(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const links = new TestLinks();
  const given: PromiseWithResolvers<void>[] = [];
  const connection = new RelayConnection(links.real, (nonce) => `signed ${nonce}`, async () => {
    given.push(Promise.withResolvers());
    await given.at(-1)!.promise;
    return { status: 200, headers: [], body: new Uint8Array([7]) };
  }, links.log);
  const accept = async (accepted = true): Promise<void> => {
    await links.settle();
    assert.equal(links.last.sent.pop(), '{"host":true}');
    links.last.receive('{"prove":"n"}');
    assert.equal(links.last.sent.pop(), '{"proof":"signed n"}');
    links.last.receive(JSON.stringify({ host: accepted }));
  };
  const ask = async () => {
    const answer = connection.ask(question, new Uint8Array());
    await links.settle();
    return { answer, id: read(links.last.sent.pop()).id };
  };
  const reply = (id: unknown, link = links.last) => link.receive(frames.encode({ id, status: 200, headers: [] }));
  return { links, connection, accept, given, ask, reply };
}

test('the host notices a dead connection, and tries less often while nothing works', async (t) => {
  const { links, connection, accept } = await host(t);
  connection.hold();
  await accept();
  for (let count = 0; count < 15; count++) {
    t.mock.timers.tick(minute);
    assert.equal(links.last.sent.pop(), 'ping');
    links.last.receive('pong');
  }
  // It stays open, also if no app here uses it.
  assert.equal(links.opened.length, 1);
  t.mock.timers.tick(2 * minute);
  assert.ok(!links.last.open);
  await accept();
  assert.equal(links.opened.length, 2);
  links.broken = true;
  links.last.end(1006);
  const before = links.attempts;
  for (let count = 0; count < 24 * 60 * 12; count++) {
    t.mock.timers.tick(5000);
    await links.settle();
  }
  // In a whole day. Each attempt that arrives costs a request.
  assert.ok(links.attempts - before < 300, String(links.attempts - before));
  links.broken = false;
  t.mock.timers.tick(5 * minute);
  await accept();
  // A relay that ends each connection at once is no better than one that cannot be reached.
  const opened = links.opened.length;
  for (let count = 0; count < 60 * 12; count++) {
    links.last.end(1006);
    t.mock.timers.tick(5000);
    await links.settle();
  }
  assert.ok(links.opened.length - opened < 25, String(links.opened.length - opened));
  connection.release();
});

test('the host asks and answers over one connection', async (t) => {
  const { links, connection, accept, given, ask, reply } = await host(t);
  // An app used its data before the central app started.
  const first = await ask();
  connection.hold();
  connection.hold();
  await accept();
  reply(first.id);
  assert.equal((await first.answer).status, 200);
  const second = await ask();
  links.last.receive(frames.encode({ from: 'me', id: second.id }));
  // A slow answer is no reason to end a connection that works.
  t.mock.timers.tick(10_000);
  assert.equal((await second.answer).status, 503);
  given[0].resolve();
  await links.settle();
  assert.deepEqual(read(links.last.sent.pop()), { to: 'me', id: second.id, status: 200, headers: [] });
  assert.ok(links.last.open);
  assert.equal(links.opened.length, 1);
  // Without the central app, it is open only while apps use it.
  const third = await ask();
  connection.release();
  assert.equal((await third.answer).status, 503);
  assert.ok(!links.last.open);
  t.mock.timers.tick(60 * minute);
  await links.settle();
  assert.equal(links.opened.length, 1);
  const fourth = await ask();
  reply(fourth.id);
  assert.equal((await fourth.answer).status, 200);
  assert.equal(links.opened.length, 2);
  t.mock.timers.tick(10 * minute);
  assert.ok(!links.last.open);
});

test('the host renews its connection without losing an answer', async (t) => {
  const { links, connection, accept, given, ask, reply } = await host(t);
  connection.hold();
  await accept();
  const old = links.last;
  for (let count = 0; count < 49; count++) {
    t.mock.timers.tick(minute);
    old.receive('pong');
  }
  const { answer, id } = await ask();
  assert.equal(links.opened.length, 1);
  reply(id, old);
  assert.equal((await answer).status, 200);
  t.mock.timers.tick(minute);
  await links.settle();
  assert.equal(links.opened.length, 2);
  // Still the host, until the relay accepts the new one.
  assert.ok(old.open);
  old.receive(frames.encode({ from: 'ann', id: 5 }));
  old.receive(frames.encode({ from: 'bob', id: 6 }));
  given[0].resolve();
  await links.settle();
  assert.deepEqual(read(old.sent.pop()), { to: 'ann', id: 5, status: 200, headers: [] });
  await accept();
  // The relay says this to the earlier one too. It means nothing.
  old.receive('{"host":false}');
  assert.ok(!old.open);
  given[1].resolve();
  await links.settle();
  assert.deepEqual(read(links.last.sent.pop()), { to: 'bob', id: 6, status: 200, headers: [] });
  connection.release();
});

test('the host stops when another computer takes over, and its apps go on', async (t) => {
  const { links, connection, accept, ask, reply } = await host(t);
  connection.hold();
  // Not recognised. The relay ends all connections when it gets another key, and then it tries again.
  await accept(false);
  t.mock.timers.tick(minute);
  assert.equal(links.last.sent.pop(), 'ping');
  assert.equal(links.opened.length, 1);
  links.last.end(1006);
  t.mock.timers.tick(1000);
  await accept();
  links.last.receive('{"host":false}');
  const { answer, id } = await ask();
  reply(id);
  assert.equal((await answer).status, 200);
  connection.hold();
  t.mock.timers.tick(60 * minute);
  await links.settle();
  assert.ok(!links.last.open);
  assert.equal(links.opened.length, 2);
  assert.deepEqual(links.last.sent, []);
});
