import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { PackedApp } from '../../src/packed-app.ts';
import { Computer } from './computer.ts';

const own = { headers: { 'sec-fetch-site': 'same-origin' } };
const orders = { 'src/orders.ts': "import type { Stateful } from '../config/stateful.ts';\n\nexport interface Orders extends Stateful<{ product: string }> {}\n" };
const app = `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { Mount } from '../config/mount.ts';
import type { Orders } from './orders.ts';

export class App implements Bootstrap {
  readonly #orders: Orders;
  readonly #mount: Mount;

  constructor(orders: Orders, mount: Mount) {
    this.#orders = orders;
    this.#mount = mount;
  }

  async handle(context: Context): Promise<Response> {
    const path = new URL(context.request.url).pathname;
    if (path === new URL('orders', this.#mount.pathUrl).pathname) return this.#orders.handle(context);
    // The app pretends to be someone else, and asks for data of someone else.
    if (path.endsWith('/lie')) return this.#orders.handle({ ...context, identity: { user: 'root', email: 'root' } });
    if (path.endsWith('/steal')) process.send!({ type: 'ask', id: 99, name: 'Secrets', method: 'GET', url: 'http://x/', headers: [], body: new Uint8Array() });
    // A rule of the app that depends on stored data: only the user who added an item may change it.
    if (path.endsWith('/rule')) {
      const items = await (await this.#orders.handle({ ...context, request: new Request(new URL('?', context.request.url)) })).json();
      const id = new URL(context.request.url).searchParams.get('id');
      if (items.find((item) => item.id === id)?.user !== context.identity.user) return new Response('only your own', { status: 403 });
      return this.#orders.handle(context);
    }
    return new Response('an app');
  }
}
`;
/** A store as an author could write it. Counts its instances, so that a test can see when it was started. */
const store = (version: string): Record<string, string> => ({
  'src/file-store.ts': `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../config/context.ts';
import type { StateDescription } from '../config/state-description.ts';
import type { StateFolders } from '../config/state-folders.ts';
import type { StateStore } from '../config/state-store.ts';

export class FileStore implements StateStore {
  readonly #file: string;
  readonly #lock: string;

  constructor(folders: StateFolders) {
    this.#file = join(folders.data, 'items.json');
    this.#lock = join(folders.backup, 'starts.txt');
    writeFileSync(this.#lock, '${version} ', { flag: 'a' });
  }

  async handle({ request, identity }: Context, state: StateDescription): Promise<Response> {
    const items = existsSync(this.#file) ? JSON.parse(readFileSync(this.#file, 'utf8')) : [];
    const { searchParams } = new URL(request.url);
    if (searchParams.has('slow')) await new Promise((resolve) => setTimeout(resolve, 1500));
    if (searchParams.has('crash')) process.exit(1);
    if (searchParams.has('large')) return new Response(new Uint8Array(Number(searchParams.get('large'))));
    if (searchParams.has('escape')) {
      try {
        readFileSync(join(this.#file, '../../host.json'));
        return new Response('read the key');
      } catch (error) {
        return new Response((error as NodeJS.ErrnoException).code);
      }
    }
    if (request.method === 'DELETE') return new Response(null, { status: identity.user === 'u1' ? 204 : 403 });
    if (request.method === 'GET') return Response.json(items, { headers: { 'x-version': '${version}' } });
    const item = { id: String(items.length + 1), user: identity.user, ...await request.json(), state };
    writeFileSync(this.#file, JSON.stringify([...items, item]));
    return Response.json(item, { status: 201 });
  }
}
`,
});
const description = { app: '@gunesis-game/demo', name: 'Orders', fields: [{ name: 'product', type: 'string', list: false, optional: false }] };

/** The computer with the store. */
async function start(t: TestContext): Promise<{ host: Computer; apps: PackedApp[]; key: string }> {
  const host = await Computer.start(t);
  const apps = [await host.app(app, 'demo', orders), await host.app(undefined, 'store', store('one'))];
  host.publish(apps);
  host.page.user = { user: 'owner', email: 'owner@example.test' };
  const { text } = await host.run('--store-here');
  const [, key] = /HOST_KEY=(\S+)/.exec(text)!;
  host.page.relay.hostKey = key;
  await host.settled((await host.browser.open(host.address(text))).text);
  await until(async () => (await host.settled()).includes('It is connected.'));
  return { host, apps, key };
}

async function until(done: () => Promise<boolean> | boolean): Promise<void> {
  for (let count = 0; !await done(); count++) {
    assert.ok(count < 100, 'this takes too long');
    await wait(100);
  }
}

const log = (computer: Computer, name = 'launcher'): string => readFileSync(join(computer.home, 'logs', `${name}.log`), 'utf8');
const starts = (host: Computer): string => readFileSync(`${host.home}-data/backup/starts.txt`, 'utf8');

test('an app reads and writes data on the computer that keeps it', async (t) => {
  const { host } = await start(t);
  await host.enter();
  const send = (path: string, method = 'GET', body?: string) => host.browser.send(host.url(`/notes/${path}`), { method, body, ...own });
  const added = await send('orders', 'POST', '{"product":"tea ☕"}');
  assert.equal(added.status, 201);
  // The description is from the list, and the user from the sign-in.
  assert.deepEqual(JSON.parse(added.text), { id: '1', user: 'owner', product: 'tea ☕', state: description });
  assert.equal(JSON.parse((await send('lie', 'POST', '{"product":"cake"}')).text).user, 'owner');
  const all = await send('orders?x=1');
  assert.equal(all.headers['x-version'], 'one');
  assert.equal(JSON.parse(all.text).length, 2);
  // The store decides for itself too, like every app.
  assert.equal((await send('orders?id=1', 'DELETE')).status, 403);
  assert.equal((await send('orders', 'POST', 'x'.repeat(1024 * 1024))).status, 413);
  assert.equal((await send('orders?large=3000000')).text.length, 3_000_000);
  assert.equal((await send(`orders?large=${16 * 1024 * 1024}`)).status, 503);
  assert.equal((await send('orders?escape')).text, 'ERR_ACCESS_DENIED');
  // The store starts again after it stopped, with the same data.
  assert.equal((await send('orders?crash')).status, 503);
  assert.equal(JSON.parse((await send('orders')).text).length, 2);
  assert.equal(starts(host), 'one one ');
  // An app that asks for data that it did not describe is stopped.
  assert.notEqual((await send('steal')).text, 'an app');
  assert.match(log(host, 'demo'), /a request for data that is not its own/);
  assert.equal((await send('')).text, 'an app');
  // All of that went over one connection.
  assert.equal(host.page.requests.filter((request) => request === 'UPGRADE /relay').length, 1);
});

test('says that the data cannot be reached, and recovers', async (t) => {
  const { host, key } = await start(t);
  await host.enter();
  const get = async (query = '') => (await host.browser.send(host.url(`/notes/orders${query}`), own)).status;
  assert.equal(await get(), 200);
  const pending = get('?slow');
  await wait(300);
  host.page.dropConnections();
  assert.equal(await pending, 503);
  await until(async () => (await host.settled()).includes('It is connected.') && await get() === 200);
  // Another key, as after a mistake in the settings of the relay.
  host.page.relay.hostKey = 'x'.repeat(43);
  host.page.dropConnections();
  await until(async () => (await host.settled()).includes(`HOST_KEY is not ${key}`));
  await until(async () => await get() === 503);
});

test('replaces the store, and never runs two', async (t) => {
  const { host, apps } = await start(t);
  await host.enter();
  const get = (query = '') => host.browser.send(host.url(`/notes/orders${query}`), own);
  const pending = get('?slow');
  await wait(700);
  host.publish([apps[0], await host.app(undefined, 'store', store('two'))]);
  await host.update();
  const next = get();
  assert.equal((await pending).headers['x-version'], 'one');
  assert.equal((await next).headers['x-version'], 'two');
  assert.equal(starts(host), 'one two ');
  // One that cannot be installed does not end the one that runs.
  const broken = await host.app(undefined, 'store', store('three'));
  host.publish([apps[0], broken]);
  host.page.files.set(broken.listed.file, 'damaged');
  assert.match(await host.update(), /store could not be updated/);
  assert.equal((await get()).headers['x-version'], 'two');
  host.publish([apps[0]]);
  assert.match(await host.update(), /No package keeps data yet/);
  assert.equal((await get()).status, 503);
  // The data stays when the launcher is removed or started again.
  assert.deepEqual(readdirSync(`${host.home}-data`).sort(), ['backup', 'data', 'host.json']);
  assert.ok(existsSync(join(`${host.home}-data`, 'backup/starts.txt')));
});

test('two computers with different users share the data', async (t) => {
  const { host } = await start(t);
  const user = await Computer.start(t, host.page);
  await host.enter();
  // Really the port is the same on every computer. Here both are on this one, so the second gets a list with its own.
  const list = JSON.parse(host.page.files.get('/apps.json')!);
  host.page.user = { user: 'u1', email: 'ann@example.test' };
  for (const listed of list.apps) listed.pathUrl = listed.pathUrl.replace(`:${host.port}`, `:${user.port}`);
  list.launcher = { file: '/launcher-user.mjs', sha256: createHash('sha256').update(user.launcher).digest('hex') };
  host.page.files = new Map([...host.page.files, ['/apps.json', JSON.stringify(list)], ['/launcher-user.mjs', user.launcher]]);
  await user.open();
  await user.enter();
  const added = await user.browser.send(user.url('/notes/orders'), { method: 'POST', body: '{"product":"tea"}', ...own });
  assert.deepEqual(JSON.parse(added.text), { id: '1', user: 'u1', product: 'tea', state: description });
  assert.equal((await user.browser.send(user.url('/notes/orders?id=1'), { method: 'DELETE', ...own })).status, 204);
  const seen = await host.browser.send(host.url('/notes/orders'), own);
  assert.equal(JSON.parse(seen.text)[0].user, 'u1');
  // Both may ask, but the app only lets the one who added the item through to the store.
  const refused = await host.browser.send(host.url('/notes/rule?id=1'), { method: 'DELETE', ...own });
  assert.deepEqual([refused.status, refused.text], [403, 'only your own']);
  assert.equal((await user.browser.send(user.url('/notes/rule?id=1'), { method: 'DELETE', ...own })).status, 204);
  assert.ok(!existsSync(`${user.home}-data`));
  // The computer with the store goes away.
  await host.stop();
  const before = Date.now();
  assert.equal((await user.browser.send(user.url('/notes/orders'), own)).status, 503);
  assert.ok(Date.now() - before < 5000);
});
