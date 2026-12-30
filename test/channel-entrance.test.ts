import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { AccessTokens } from '../src/worker/access-tokens.ts';
import { AccessSigner } from './access-signer.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

const frames = new RelayFrames();

/** Our Worker and relay, and one computer where `answer` is subscribed to the hub "notes". */
async function start(answer?: (head: any, body: Uint8Array) => [head: object | null, body?: string | Uint8Array] | undefined) {
  const [relay, signer] = [new FakeRelay(), new AccessSigner()];
  const worker = relay.worker(new AccessTokens(signer.issuer, signer.fetch));
  const launcher = async (user: string): Promise<FakeSocket> => {
    const headers = { upgrade: 'websocket', 'cf-access-jwt-assertion': signer.token({ sub: user }) };
    return (await worker.fetch(new Request('https://apps.test/relay', { headers })) as unknown as { socket: FakeSocket }).socket;
  };
  const socket = await launcher('owner');
  const subscribe = () => relay.receive(socket, frames.encode({ launcher: 'l1', subscriptions: [{ app: 'a', kind: 'hub', name: 'notes' }] }).buffer);
  if (answer) {
    await subscribe();
    socket.connect((message) => {
      const { head, body } = frames.decode((message as Uint8Array).slice().buffer)!;
      const given = head.channel === undefined ? undefined : answer(head, body);
      if (given) queueMicrotask(() => void relay.receive(socket, frames.encode({ to: head.from, id: head.id, answer: given[0] }, Buffer.from(given[1] ?? '')).buffer));
    }, () => {});
  }
  const token = signer.token({ aud: [signer.channels] });
  const send = (path: string, init: RequestInit = {}) =>
    worker.fetch(new Request(`https://apps.test${path}`, { method: 'POST', ...init, headers: { 'cf-access-jwt-assertion': token, ...init.headers as object } }));
  return { relay, signer, send, socket, launcher };
}

test('the body of a request becomes a message, and the answer its response', async () => {
  const got: any[] = [];
  const { relay, send } = await start((head, body) => {
    got.push({ ...head, body: Buffer.from(body).toString() });
    return [{ status: 418, headers: [['Content-Type', 'text/x-tea'], ['set-cookie', 'a=b'], ['location', '/']] }, 'tea ☕'];
  });
  const response = await send('/channels/notes?user=root', { body: '{"a":"é"}', headers: { 'content-type': 'application/json', 'x-identity': 'root' } });
  assert.deepEqual([response.status, await response.text()], [418, 'tea ☕']);
  assert.deepEqual(Object.fromEntries(response.headers), { 'cache-control': 'no-store', 'content-type': 'text/x-tea', 'x-content-type-options': 'nosniff' });
  const { from, ...message } = got[0];
  assert.deepEqual(message, { id: 1, channel: 'notes', text: true, identity: { user: 'u1', email: 'ann@example.test' }, body: '{"a":"é"}' });
  // Two connections, and the messages of the computer, the program and the answer.
  assert.deepEqual(relay.counted, { connections: 2, messages: 3 });
  // Its connection is closed again, so only the one of the computer is left.
  assert.equal(relay.getWebSockets().filter(({ readyState }) => readyState === 1).length, 1);

  for (const [type, text] of [
    ['text/plain;charset=UTF-8', true], ['Text/CSV', true], ['application/json; charset="utf-8"', true],
    ['text/plain; charset=latin1', false], ['application/octet-stream', false], ['application/json-seq', false], ['', false],
  ] as const) {
    await send('/channels/notes', { body: Buffer.from('x'), headers: type ? { 'content-type': type } : {} });
    assert.equal(got.at(-1).text, text, type);
  }
  assert.equal((await send('/channels/notes')).status, 418);
  // Programs do not get at the files of the users.
  assert.equal((await send('/channels/drive', { body: '{"changes":{"after":0}}' })).status, 403);
  assert.equal(got.at(-1).body, '');
});

test('says why there is no answer', async (t) => {
  let given: [object | null] | undefined = [null];
  const { send, relay, socket } = await start(() => given);
  const error = async (path: string, init?: RequestInit) => {
    const response = await send(path, init);
    return [response.status, (await response.json() as { error: string }).error];
  };
  assert.deepEqual(await error('/channels/notes'), [502, 'every subscriber failed or stopped']);
  assert.deepEqual(await error('/channels/other'), [503, 'nobody is subscribed to this channel']);
  // The name of a channel can be any text.
  assert.equal((await error('/channels/caf%C3%A9%2F'))[0], 503);
  for (const path of ['/channels/', '/channels/%ff', '/channels']) assert.equal((await error(path))[0], 404, path);
  assert.equal((await error('/channels/notes', { body: new Uint8Array(1024 * 1024 + 1) }))[0], 413);
  given = [{ status: 204, headers: [] }];
  const largest = await send('/channels/notes', { body: new Uint8Array(1024 * 1024) });
  assert.deepEqual([largest.status, largest.body], [204, null]);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  given = undefined;
  const late = error('/channels/notes');
  const before = relay.counted.messages;
  while (relay.counted.messages === before) await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(10_000);
  assert.equal((await late)[0], 504);
  assert.equal(socket.code, undefined);
});

test('is only for programs that a user signed in to, for channels', async () => {
  const { send, signer, relay } = await start(() => [{ status: 200, headers: [] }]);
  assert.equal((await send('/channels/notes')).status, 200);
  const { connections } = relay.counted;
  for (const token of ['', 'a.b.c', signer.token(), signer.token({ aud: [signer.channels], email: undefined })]) {
    assert.equal((await send('/channels/notes', { headers: { 'cf-access-jwt-assertion': token } })).status, 401);
  }
  // Its token opens nothing else, so such a program cannot subscribe to a channel.
  for (const path of ['/relay', '/identity']) assert.equal((await send(path, { method: 'GET', headers: { upgrade: 'websocket' } })).status, 401);
  for (const method of ['GET', 'DELETE', 'PUT', 'OPTIONS']) assert.equal((await send('/channels/notes', { method })).status, 405);
  for (const origin of ['https://evil.test', 'null']) assert.equal((await send('/channels/notes', { headers: { origin } })).status, 403);
  assert.equal(relay.counted.connections, connections);
});

test('leaves half of the day to the apps', async () => {
  const { send, relay, socket, launcher } = await start(() => [{ status: 200, headers: [] }]);
  // Each costs 22, and the computer used 21.
  relay.limit = 200;
  for (let count = 0; count < 3; count++) assert.equal((await send('/channels/notes')).status, 200);
  const { connections } = relay.counted;
  for (let count = 0; count < 3; count++) assert.equal((await send('/channels/notes')).status, 429);
  assert.equal(relay.counted.connections, connections + 1);
  // Nobody's connection ends, and a launcher can still connect.
  assert.equal(socket.code, undefined);
  assert.equal((await launcher('ben')).readyState, 1);
});
