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
const orders = {
  'src/orders.ts': "import type { Stateful } from '../config/stateful.ts';\n\nexport interface Orders extends Stateful<{ product: string }> {}\n",
  'src/saved-orders.ts': "import type { Hydration } from '../config/hydration.ts';\nimport type { Orders } from './orders.ts';\n\nexport interface SavedOrders extends Hydration<Orders> {}\n",
};
const app = `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { Mount } from '../config/mount.ts';
import type { Orders } from './orders.ts';
import type { SavedOrders } from './saved-orders.ts';

export class App implements Bootstrap {
  readonly #orders: Orders;
  readonly #saved: SavedOrders;
  readonly #mount: Mount;

  constructor(orders: Orders, mount: Mount, saved: SavedOrders) {
    this.#orders = orders;
    this.#saved = saved;
    this.#mount = mount;
  }

  async handle(context: Context): Promise<Response> {
    const path = new URL(context.request.url).pathname;
    if (path === new URL('orders', this.#mount.pathUrl).pathname) return this.#orders.handle(context);
    // The app pretends to be someone else, and asks for data of someone else.
    if (path.endsWith('/lie')) return this.#orders.handle({ ...context, identity: { user: 'root', email: 'root' } });
    if (path.endsWith('/steal')) process.send!({ type: 'ask', id: 99, name: 'Secrets', method: 'GET', url: 'http://x/', headers: [], body: new Uint8Array() });
    // Continues from what was saved. The rest of the path is for the central app of this test.
    if (path.includes('/saved')) return Response.json((await this.#saved.handle(context)).map(({ id, user, product }) => [id, user, product]));
    if (path.endsWith('/copied')) return Response.json(await this.#saved.handle({ ...context }));
    if (path.endsWith('/both')) {
      const before = (await this.#saved.handle(context)).length;
      const { status } = await this.#orders.handle(context);
      return Response.json([before, status, (await this.#saved.handle(context)).length]);
    }
    // A rule of the app that depends on saved data: only the user who added an item may change it.
    if (path.endsWith('/rule')) {
      const items = await this.#saved.handle(context);
      const id = new URL(context.request.url).searchParams.get('id');
      if (items.find((item) => item.id === id)?.user !== context.identity.user) return new Response('only your own', { status: 403 });
      return this.#orders.handle(context);
    }
    return new Response('an app');
  }
}
`;
/** A central app, as an author could write it. Counts its instances, so that a test can see when it was started. */
const central = (version: string): Record<string, string> => ({
  'src/files.ts': "import type { Folder } from '../config/folder.ts';\nimport type { StateStore } from '../config/state-store.ts';\n\nexport interface Files extends StateStore<{ data: Folder; backup: Folder }> {}\n",
  'src/app.ts': `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { Files } from './files.ts';

export class Central implements Bootstrap {
  readonly #files: Files;
  readonly #file: string;
  readonly #lock: string;

  constructor(files: Files) {
    this.#files = files;
    this.#file = join(files.needs.data.path, 'items.json');
    this.#lock = join(files.needs.backup.path, 'starts.txt');
    writeFileSync(this.#lock, '${version} ', { flag: 'a' });
  }

  async handle(context: Context): Promise<Response> {
    const { request, identity } = context;
    const state = this.#files.describe(context);
    if (this.#files.describe({ ...context }) !== undefined) throw new Error('it knows a copy');
    if (state === undefined) return new Response('a page of its own');
    const items = existsSync(this.#file) ? JSON.parse(readFileSync(this.#file, 'utf8')) : [];
    const { pathname, searchParams } = new URL(request.url);
    if (pathname.endsWith('/refused')) return new Response('no', { status: 403 });
    if (pathname.endsWith('/broken')) return new Response('not JSON');
    if (pathname.endsWith('/gone')) return new Response('[]', { status: 404 });
    if (searchParams.has('slow')) await new Promise((resolve) => setTimeout(resolve, 1500));
    if (searchParams.has('crash')) process.exit(1);
    if (searchParams.has('large')) return new Response(new Uint8Array(Number(searchParams.get('large'))));
    if (searchParams.has('escape')) {
      try {
        readFileSync(join(this.#file, '../../../../computer.json'));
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

/** A computer that was chosen to run the central app. */
async function start(t: TestContext): Promise<{ host: Computer; apps: PackedApp[] }> {
  const host = await Computer.start(t);
  host.publish([]);
  host.page.user = { user: 'owner', email: 'owner@example.test' };
  const shown = await host.open();
  host.hostKey = /This computer: ([\w-]{43})</.exec(shown)![1];
  host.page.relay.hostKey = host.hostKey;
  const apps = [await host.app(app, 'demo', orders), await host.app(undefined, 'central', central('one'))];
  // Without an app that takes its requests, a computer has nothing to do with the relay.
  host.publish([apps[0]]);
  assert.match(await host.update(), /app=demo/);
  assert.ok(!host.page.requests.includes('UPGRADE /relay'));
  host.publish(apps);
  await host.update();
  await until(() => log(host).includes('the host is connected'));
  return { host, apps };
}

async function until(done: () => Promise<boolean> | boolean): Promise<void> {
  for (let count = 0; !await done(); count++) {
    assert.ok(count < 100, 'this takes too long');
    await wait(100);
  }
}

const log = (computer: Computer, name = 'launcher'): string => readFileSync(join(computer.home, 'logs', `${name}.log`), 'utf8');
const starts = (host: Computer, app = 'central'): string => readFileSync(`${host.home}/folders/${app}/backup/starts.txt`, 'utf8');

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
  // The central app decides for itself too, like every app.
  assert.equal((await send('orders?id=1', 'DELETE')).status, 403);
  assert.equal((await send('orders', 'POST', 'x'.repeat(1024 * 1024))).status, 413);
  assert.equal((await send('orders?large=3000000')).text.length, 3_000_000);
  assert.equal((await send(`orders?large=${16 * 1024 * 1024}`)).status, 503);
  assert.equal((await send('orders?escape')).text, 'ERR_ACCESS_DENIED');
  // It starts again after it stopped, with the same data.
  assert.equal((await send('orders?crash')).status, 503);
  assert.equal(JSON.parse((await send('orders')).text).length, 2);
  assert.equal(starts(host), 'one one ');
  // The saved items come back to the code of the app, whatever the request is, which can still be handed over.
  const saved = [['1', 'owner', 'tea ☕'], ['2', 'owner', 'cake']];
  for (const [path, method, body] of [['saved'], ['saved?id=1'], ['saved', 'POST', 'x']]) assert.deepEqual(JSON.parse((await send(path, method, body)).text), saved);
  assert.deepEqual(JSON.parse((await send('both', 'POST', '{"product":"milk"}')).text), [2, 201, 3]);
  for (const [path, status] of [['saved/refused', 403], ['saved/broken', 503], ['saved/gone', 503], ['copied', 500]] as const) assert.equal((await send(path)).status, status, path);
  // Its own pages come from the same instance, which knows that they are not requests for data.
  await host.enter('central');
  assert.equal((await host.browser.send(host.url('/notes/', 'central'), own)).text, 'a page of its own');
  assert.equal(starts(host), 'one one ');
  // An app that asks for data that it did not describe is stopped.
  assert.notEqual((await send('steal')).text, 'an app');
  assert.match(log(host, 'demo'), /a request for data that is not its own/);
  assert.equal((await send('')).text, 'an app');
  // All of that went over one connection, the requests and the answers.
  assert.equal(host.page.requests.filter((request) => request === 'UPGRADE /relay').length, 1);
});

test('says that the data cannot be reached, and recovers', async (t) => {
  const { host } = await start(t);
  await host.enter();
  const get = async (query = '') => (await host.browser.send(host.url(`/notes/orders${query}`), own)).status;
  assert.equal(await get(), 200);
  const pending = get('?slow');
  await wait(300);
  host.page.dropConnections();
  assert.equal(await pending, 503);
  await until(async () => await get() === 200);
  // Another key, as after a mistake in the settings of the relay.
  host.page.relay.hostKey = 'x'.repeat(43);
  host.page.dropConnections();
  await until(async () => await get() === 503);
});

test('replaces the central app, and never runs two', async (t) => {
  const { host, apps } = await start(t);
  await host.enter();
  const get = (query = '') => host.browser.send(host.url(`/notes/orders${query}`), own);
  const pending = get('?slow');
  await wait(700);
  host.publish([apps[0], await host.app(undefined, 'central', central('two'))]);
  await host.update();
  const next = get();
  assert.equal((await pending).headers['x-version'], 'one');
  assert.equal((await next).headers['x-version'], 'two');
  assert.equal(starts(host), 'one two ');
  // One that cannot be installed does not end the one that runs.
  const broken = await host.app(undefined, 'central', central('three'));
  host.publish([apps[0], broken]);
  host.page.files.set(broken.listed.file, 'damaged');
  assert.match(await host.update(), /central could not be updated/);
  assert.equal((await get()).headers['x-version'], 'two');
  // Another package is the central app. It has folders of its own, like every app.
  const last = get('?slow');
  await wait(300);
  host.publish([apps[0], await host.app(central('four')['src/app.ts'], 'another', central('four'))]);
  await host.update();
  const first = get();
  assert.equal((await last).headers['x-version'], 'two');
  assert.equal((await first).headers['x-version'], 'four');
  assert.equal(starts(host), 'one two ');
  assert.equal(starts(host, 'another'), 'four ');
  host.publish([apps[0]]);
  await host.update();
  assert.equal((await get()).status, 503);
  // What is in the folders of an app stays when the app is gone.
  assert.deepEqual(readdirSync(join(host.home, 'folders')).sort(), ['another', 'central']);
  assert.equal(starts(host), 'one two ');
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
  // Only the chosen computer runs the central app.
  const shown = await user.open();
  assert.ok(shown.includes('app=demo') && !shown.includes('app=central'), shown);
  await user.enter();
  const added = await user.browser.send(user.url('/notes/orders'), { method: 'POST', body: '{"product":"tea"}', ...own });
  assert.deepEqual(JSON.parse(added.text), { id: '1', user: 'u1', product: 'tea', state: description });
  assert.equal((await user.browser.send(user.url('/notes/orders?id=1'), { method: 'DELETE', ...own })).status, 204);
  const seen = await host.browser.send(host.url('/notes/orders'), own);
  assert.equal(JSON.parse(seen.text)[0].user, 'u1');
  // After a restart, the app goes on where it was.
  await user.run('--stop');
  await wait(500);
  await user.open();
  await user.enter();
  assert.deepEqual(JSON.parse((await user.browser.send(user.url('/notes/saved'), own)).text), [['1', 'u1', 'tea']]);
  // Both may ask, but the app only lets the one who added the item through to the relay.
  const refused = await host.browser.send(host.url('/notes/rule?id=1'), { method: 'DELETE', ...own });
  assert.deepEqual([refused.status, refused.text], [403, 'only your own']);
  assert.equal((await user.browser.send(user.url('/notes/rule?id=1'), { method: 'DELETE', ...own })).status, 204);
  assert.ok(!existsSync(join(user.home, 'folders')));
  // The host goes away.
  await host.stop();
  const before = Date.now();
  assert.equal((await user.browser.send(user.url('/notes/orders'), own)).status, 503);
  assert.ok(Date.now() - before < 5000);
});
