import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ListedApp } from '../../src/launcher/listed-app.ts';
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
const centralApp = (version: string): Record<string, string> => ({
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
        readFileSync(join(this.#file, '../../../../sign-in.json'));
        return new Response('read the sign-in');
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

/** A computer whose user runs the app that answers. */
async function start(t: TestContext): Promise<{ computer: Computer; apps: ListedApp[] }> {
  const computer = await Computer.start(t);
  await computer.publish([]);
  computer.page.user = { user: 'owner', email: 'owner@example.test' };
  await computer.open();
  const apps = [await computer.app(app, 'demo', orders), await computer.app(undefined, 'central', centralApp('one'))];
  await computer.publish(apps);
  assert.match(await computer.update(), /app=central[^]*app=demo/);
  // Only when the user runs the app, the launcher and the relay find out what it does.
  await wait(500);
  assert.ok(!computer.page.requests.includes('UPGRADE /relay'));
  await computer.enter('central');
  assert.equal((await computer.browser.send(computer.url('/notes/', 'central'), own)).text, 'a page of its own');
  await until(() => log(computer).includes('connected to the relay'));
  return { computer, apps };
}

async function until(done: () => Promise<boolean> | boolean): Promise<void> {
  for (let count = 0; !await done(); count++) {
    assert.ok(count < 100, 'this takes too long');
    await wait(100);
  }
}

const log = (computer: Computer, name = 'launcher'): string => readFileSync(join(computer.home, 'logs', `${name}.log`), 'utf8');
const starts = (computer: Computer, app = 'central'): string => readFileSync(`${computer.home}/folders/${app}/backup/starts.txt`, 'utf8');

test('an app reads and writes data on the computer that keeps it', async (t) => {
  const { computer } = await start(t);
  await computer.enter();
  const send = (path: string, method = 'GET', body?: string) => computer.browser.send(computer.url(`/notes/${path}`), { method, body, ...own });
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
  assert.equal((await send('orders', 'POST', 'x'.repeat(15 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await send('orders?large=3000000')).text.length, 3_000_000);
  assert.equal((await send(`orders?large=${16 * 1024 * 1024}`)).status, 503);
  assert.equal((await send('orders?escape')).text, 'ERR_ACCESS_DENIED');
  // It starts again after it stopped, with the same data.
  assert.equal((await send('orders?crash')).status, 503);
  assert.equal(JSON.parse((await send('orders')).text).length, 2);
  assert.equal(starts(computer), 'one one ');
  // The saved items come back to the code of the app, whatever the request is, which can still be handed over.
  const saved = [['1', 'owner', 'tea ☕'], ['2', 'owner', 'cake']];
  for (const [path, method, body] of [['saved'], ['saved?id=1'], ['saved', 'POST', 'x']]) assert.deepEqual(JSON.parse((await send(path, method, body)).text), saved);
  assert.deepEqual(JSON.parse((await send('both', 'POST', '{"product":"milk"}')).text), [2, 201, 3]);
  for (const [path, status] of [['saved/refused', 403], ['saved/broken', 503], ['saved/gone', 503], ['copied', 500]] as const) assert.equal((await send(path)).status, status, path);
  // Its own pages come from the same instance, which knows that they are not requests for data.
  await computer.enter('central');
  assert.equal((await computer.browser.send(computer.url('/notes/', 'central'), own)).text, 'a page of its own');
  assert.equal(starts(computer), 'one one ');
  // An app that asks for data that it did not describe is stopped.
  assert.notEqual((await send('steal')).text, 'an app');
  assert.match(log(computer, 'demo'), /a request for data that is not its own/);
  assert.equal((await send('')).text, 'an app');
  // All of that went over one connection, the requests and the answers.
  assert.equal(computer.page.requests.filter((request) => request === 'UPGRADE /relay').length, 1);
});

test('says that the data cannot be reached, and recovers', async (t) => {
  const { computer } = await start(t);
  await computer.enter();
  const get = async (query = '') => (await computer.browser.send(computer.url(`/notes/orders${query}`), own)).status;
  assert.equal(await get(), 200);
  const pending = get('?slow');
  await wait(300);
  computer.page.dropConnections();
  assert.equal(await pending, 503);
  await until(async () => await get() === 200);
});

test('replaces the app that answers, and never runs two', async (t) => {
  const { computer, apps } = await start(t);
  await computer.enter();
  const get = (query = '') => computer.browser.send(computer.url(`/notes/orders${query}`), own);
  const pending = get('?slow');
  await wait(700);
  const two = await computer.app(undefined, 'central', centralApp('two'));
  await computer.publish([apps[0], two]);
  await computer.update();
  const next = get();
  assert.equal((await pending).headers['x-version'], 'one');
  assert.equal((await next).headers['x-version'], 'two');
  assert.equal(starts(computer), 'one two ');
  // One that cannot be installed does not end the one that runs.
  const broken = await computer.app(undefined, 'central', centralApp('three'));
  await computer.publish([apps[0], broken]);
  computer.page.files.delete(`/npm/${broken.package}/-/central-${broken.version}.tgz`);
  assert.match(await computer.update(), /The apps could not be updated/);
  assert.equal((await get()).headers['x-version'], 'two');
  // Another app that answers does not take the questions from the one that runs, and still shows its own pages.
  const another = await computer.app(centralApp('four')['src/app.ts'], 'another', centralApp('four'));
  await computer.publish([apps[0], two, another]);
  await computer.update();
  await computer.enter('another');
  const open = () => computer.browser.send(computer.url('/notes/', 'another'), own);
  assert.equal((await open()).text, 'a page of its own');
  assert.match(log(computer), /central was the first here to answer questions, so another gets none/);
  assert.equal((await get()).headers['x-version'], 'two');
  // Also not by itself when that one is gone, because it has other data.
  const last = get('?slow');
  await wait(300);
  await computer.publish([apps[0], another]);
  await computer.update();
  assert.equal((await last).headers['x-version'], 'two');
  assert.equal((await get()).status, 503);
  // Only when the user opens it again. It has folders of its own, like every app.
  await open();
  assert.equal((await get()).headers['x-version'], 'four');
  assert.equal(starts(computer), 'one two two ');
  assert.equal(starts(computer, 'another'), 'four four ');
  await computer.publish([apps[0]]);
  await computer.update();
  assert.equal((await get()).status, 503);
  // What is in the folders of an app stays when the app is gone.
  assert.deepEqual(readdirSync(join(computer.home, 'folders')).sort(), ['another', 'central']);
  assert.equal(starts(computer), 'one two two ');
});

test('two computers with different users share the data', async (t) => {
  const { computer, apps } = await start(t);
  const other = await Computer.start(t, computer.page);
  await computer.enter();
  // Really the port is the same on every computer. Here both are on this one, so the second gets a list with its own.
  computer.page.user = { user: 'u1', email: 'ann@example.test' };
  await other.publish(apps.map((listed) => ({ ...listed, pathUrl: listed.pathUrl.replace(`:${computer.port}`, `:${other.port}`) })));
  await other.open();
  // This user opens the app too. It gets no questions, because it runs on the first computer.
  await other.enter('central');
  assert.equal((await other.browser.send(other.url('/notes/', 'central'), own)).text, 'a page of its own');
  await until(() => log(other).includes('answers the questions already'));
  await other.enter();
  const added = await other.browser.send(other.url('/notes/orders'), { method: 'POST', body: '{"product":"tea"}', ...own });
  assert.deepEqual(JSON.parse(added.text), { id: '1', user: 'u1', product: 'tea', state: description });
  assert.equal((await other.browser.send(other.url('/notes/orders?id=1'), { method: 'DELETE', ...own })).status, 204);
  const seen = await computer.browser.send(computer.url('/notes/orders'), own);
  assert.equal(JSON.parse(seen.text)[0].user, 'u1');
  // After a restart, the app goes on where it was.
  await other.run('--stop');
  await wait(500);
  await other.open();
  await other.enter();
  assert.deepEqual(JSON.parse((await other.browser.send(other.url('/notes/saved'), own)).text), [['1', 'u1', 'tea']]);
  // Both may ask, but the app only lets the one who added the item through to the relay.
  const refused = await computer.browser.send(computer.url('/notes/rule?id=1'), { method: 'DELETE', ...own });
  assert.deepEqual([refused.status, refused.text], [403, 'only your own']);
  assert.equal((await other.browser.send(other.url('/notes/rule?id=1'), { method: 'DELETE', ...own })).status, 204);
  assert.ok(!existsSync(join(other.home, 'folders/central/data/items.json')));
  // The computer that answers goes away.
  await computer.stop();
  const before = Date.now();
  assert.equal((await other.browser.send(other.url('/notes/orders'), own)).status, 503);
  assert.ok(Date.now() - before < 5000);
});
