import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RelayFrames } from '../src/relay/relay-frames.ts';
import { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

const frames = new RelayFrames();
const ann = { user: 'u-ann', email: 'Ann@example.test' };

/** A launcher that is connected to the relay, and talks to the channel `drive`. */
class Launcher {
  readonly relay: FakeRelay;
  readonly socket: FakeSocket;
  #id = 0;

  constructor(relay: FakeRelay, socket: FakeSocket) {
    this.relay = relay;
    this.socket = socket;
  }

  static async connect(relay: FakeRelay, identity = ann, sealed?: string): Promise<Launcher> {
    const headers: Record<string, string> = { 'x-identity': encodeURIComponent(JSON.stringify(identity)) };
    if (sealed !== undefined) headers['x-drive'] = sealed;
    const response = await relay.get('relay').fetch(new Request('https://relay.invalid/relay', { headers }));
    return new Launcher(relay, (response as unknown as { socket: FakeSocket }).socket);
  }

  /** Returns the answer of the relay, with the body as text. */
  async drive(line: object, body = ''): Promise<{ status: number; headers: [string, string][]; body: string }> {
    const id = ++this.#id;
    await this.relay.receive(this.socket, frames.encode({ id, channel: 'drive', senderApp: '@a/notes', text: false }, Buffer.from(`${JSON.stringify(line)}\n${body}`)).buffer);
    const { head, body: content } = frames.decode((this.socket.sent.shift() as Uint8Array).slice().buffer)!;
    assert.equal(head.id, id);
    const { status, headers } = head.answer as { status: number; headers: [string, string][] };
    return { status, headers, body: Buffer.from(content).toString() };
  }

  /** What the launcher does: start, the user agrees at Google, and connect. Returns the sealed copy. */
  async connectDrive(): Promise<string> {
    const started = await this.drive({ start: { state: 'a-random-value-of-the-launcher' } });
    assert.equal(started.status, 200);
    const back = new URL(this.relay.google.consent(new URL(JSON.parse(started.body).address)));
    assert.equal(back.searchParams.get('state'), 'a-random-value-of-the-launcher');
    const connected = await this.drive({ connect: { code: back.searchParams.get('code') } });
    assert.equal(connected.status, 200, connected.body);
    return connected.body;
  }
}

test('connects Drive after the sign-in, and calls Drive as the user of the connection', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.connect(relay);
  assert.equal((await launcher.drive({ method: 'GET', path: '/drive/v3/files' })).status, 401);

  const started = await launcher.drive({ start: { state: 'a-random-value-of-the-launcher' } });
  const address = new URL(JSON.parse(started.body).address);
  assert.equal(address.origin + address.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual(Object.fromEntries(address.searchParams), {
    client_id: 'drive-client', redirect_uri: 'http://127.0.0.1:4100/drive-connected', response_type: 'code',
    scope: 'openid email https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent',
    login_hint: ann.email, state: 'a-random-value-of-the-launcher',
  });
  // Without the client secret, which only the relay has, the code is of no use.
  const code = new URL(google.consent(address)).searchParams.get('code')!;
  const stolen = await google.fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: 'drive-client', redirect_uri: google.secrets.DRIVE_RETURN }) });
  assert.equal(stolen.status, 400);
  const connected = await launcher.drive({ connect: { code } });
  assert.equal(connected.status, 200);
  const sealed = connected.body;
  // Nothing of Google can be read in the copy.
  assert.doesNotMatch(Buffer.from(sealed, 'base64url').toString('latin1'), /g-refresh|g-access|u-ann/);

  const upload = await launcher.drive({ method: 'POST', path: '/upload/drive/v3/files', query: { uploadType: 'media' }, type: 'text/plain' }, 'tea');
  assert.deepEqual(upload, { status: 200, headers: [['content-type', 'application/json']], body: '{"id":"f1"}' });
  assert.deepEqual(google.requests, [{ method: 'POST', url: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=media', type: 'text/plain', body: 'tea' }]);
  // Nothing is kept in the storage, and the copy is never sent to apps.
  assert.equal(relay.storage.kv.writes, 1);

  // A new connection brings the copy, and the relay renews Google's token itself.
  const next = await Launcher.connect(relay, ann, sealed);
  google.expire();
  assert.equal((await next.drive({ method: 'GET', path: '/drive/v3/files' })).status, 200);
  assert.equal((await next.drive({ method: 'GET', path: '/drive/v3/files' })).status, 200);
  assert.equal(google.renewals, 1);
});

test('passes on what an upload that can be continued needs', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  relay.google.drive = () => new Response(null, { status: 308, headers: { range: 'bytes=0-3', location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x', 'set-cookie': 'a=b' } });
  const part = await launcher.drive({ method: 'PUT', path: '/upload/drive/v3/files', query: { uploadType: 'resumable', upload_id: 'x' }, contentRange: 'bytes 0-3/8' }, 'tea!');
  assert.equal(part.status, 308);
  assert.deepEqual(part.headers, [['location', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x'], ['range', 'bytes=0-3']]);
});

test('only the Google account of the user who signed in, and only for that user', async () => {
  const relay = new FakeRelay();
  const { google } = relay;
  const launcher = await Launcher.connect(relay);
  google.account = 'bob@example.test';
  const started = await launcher.drive({ start: { state: 'a-random-value-of-the-launcher' } });
  const code = new URL(google.consent(new URL(JSON.parse(started.body).address))).searchParams.get('code');
  assert.equal((await launcher.drive({ connect: { code } })).status, 403);
  assert.equal((await launcher.drive({ method: 'GET', path: '/drive/v3/files' })).status, 401);
  assert.equal((await launcher.drive({ connect: { code: 'made-up' } })).status, 401);

  google.account = undefined;
  const sealed = await launcher.connectDrive();
  // Someone else with the copy of Ann.
  const bob = await Launcher.connect(relay, { user: 'u-bob', email: 'bob@example.test' }, sealed);
  assert.equal((await bob.drive({ method: 'GET', path: '/drive/v3/files' })).status, 403);
  // A changed copy.
  const changed = await Launcher.connect(relay, ann, `${sealed.slice(0, -2)}AA`);
  assert.equal((await changed.drive({ method: 'GET', path: '/drive/v3/files' })).status, 401);
  // The user took the permission back at Google.
  google.revoke();
  assert.equal((await launcher.drive({ method: 'GET', path: '/drive/v3/files' })).status, 401);
  assert.equal(google.requests.length, 0);
});

test('calls nothing but the Drive API, and nobody else gets the messages', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  const other = await Launcher.connect(relay, { user: 'u-bob', email: 'bob@example.test' });
  await relay.receive(other.socket, frames.encode({ launcher: 'l2', subscriptions: [{ app: '@a/spy', kind: 'group', name: 'drive' }] }).buffer);
  assert.deepEqual(frames.decode((other.socket.sent.shift() as Uint8Array).slice().buffer)!.head, { refused: ['@a/spy'] });
  for (const line of [
    { method: 'GET', path: '/drive/v3/../../oauth2/v1/userinfo' },
    { method: 'GET', path: '/gmail/v1/users/me/messages' },
    { method: 'GET', path: 'https://example.test/drive/v3/files' },
    { method: 'GET', path: '//example.test/drive/v3/files' },
    { method: 'GET', path: '/drive/v3/files?q=x' },
    { method: 'TRACE', path: '/drive/v3/files' },
    { method: 'GET', path: '/drive/v3/files', query: { q: 1 } },
    { method: 'GET', path: '/drive/v3/files', type: 7 },
  ]) assert.equal((await launcher.drive(line)).status, 400, JSON.stringify(line));
  assert.equal((await launcher.drive({ method: 'POST', path: '/upload/drive/v3/files' }, 'x'.repeat(4 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await launcher.drive({ start: { state: 'short' } })).status, 400);
  await relay.receive(launcher.socket, frames.encode({ id: 99, channel: 'drive', text: true }, Buffer.from('no json')).buffer);
  assert.deepEqual(frames.decode((launcher.socket.sent.shift() as Uint8Array).slice().buffer)!.head, { id: 99, answer: { status: 400, headers: [['content-type', 'application/json']] } });
  assert.equal(relay.google.requests.length, 0);
  assert.ok(other.socket.sent.length === 0);
});

test('says so when Google does not answer in time, or answers too much', async () => {
  const relay = new FakeRelay();
  const launcher = await Launcher.connect(relay);
  await launcher.connectDrive();
  relay.google.drive = () => new Response('x'.repeat(4 * 1024 * 1024 + 1));
  assert.equal((await launcher.drive({ method: 'GET', path: '/drive/v3/files/f1', query: { alt: 'media' } })).status, 502);
  relay.google.drive = () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
  assert.equal((await launcher.drive({ method: 'GET', path: '/drive/v3/files' })).status, 504);
});
