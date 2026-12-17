import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ListedApp } from '../../src/launcher/listed-app.ts';
import { Computer } from './computer.ts';

const own = { headers: { 'sec-fetch-site': 'same-origin' } };
const toNotes = "import type { StateProducer } from '../config/state-producer.ts';\n\nexport interface Notes extends StateProducer<'notes'> {}\n";
const toNews = "import type { StateProducer } from '../config/state-producer.ts';\n\nexport interface News extends StateProducer<'news'> {}\n";
const incoming = "import type { StateConsumer } from '../config/state-consumer.ts';\n\nexport interface Incoming extends StateConsumer {}\n";
const folder = (name: string): string => `import type { Folder } from '../config/folder.ts';\n\nexport interface ${name} extends Folder {}\n`;

/** An app that sends what the browser sends to it, and is on no channel. */
const demo = {
  'src/notes.ts': toNotes,
  'src/news.ts': toNews,
  'src/app.ts': `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { Mount } from '../config/mount.ts';
import type { News } from './news.ts';
import type { Notes } from './notes.ts';

export class App implements Bootstrap {
  readonly #notes: Notes;
  readonly #news: News;

  constructor(notes: Notes, mount: Mount, news: News) {
    this.#notes = notes;
    this.#news = news;
  }

  async handle(context: Context): Promise<Response> {
    const { request, identity } = context;
    const path = new URL(request.url).pathname.slice('/notes/'.length);
    const nobody = new Response('nobody', { status: 404 });
    if (path === 'bytes') return await this.#notes.produce(context, new Uint8Array(await request.arrayBuffer())) ?? nobody;
    const text = await request.text();
    // The app pretends to be someone else, and sends to a channel that it did not declare.
    if (path === 'lie') return await this.#notes.produce({ ...context, identity: { user: 'root', email: 'root' } }, text) ?? nobody;
    if (path === 'steal') process.send!({ type: 'produce', id: 99, channel: 'secrets', state: '' });
    if (path === 'wrong') return await this.#notes.produce(context, { text } as unknown as string) ?? nobody;
    if (path === 'news') return await this.#news.produce(context, text) ?? nobody;
    if (path === 'notes') return await this.#notes.produce(context, text).catch((error) => new Response(error.message, { status: 599 })) ?? nobody;
    return new Response(\`\${typeof context.senderApp} \${identity.user}\`);
  }
}
`,
};

/** A hub with folders, as an author could write it. Counts its instances, so that a test can see when it was started. */
const notebook = (version: string): Record<string, string> => ({
  'src/incoming.ts': incoming,
  'src/data.ts': folder('Data'),
  'src/backup.ts': folder('Backup'),
  'src/news.ts': toNews,
  'src/app.ts': `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../config/context.ts';
import type { HubChannel } from '../config/hub-channel.ts';
import type { Backup } from './backup.ts';
import type { Data } from './data.ts';
import type { Incoming } from './incoming.ts';
import type { News } from './news.ts';

export class Notebook implements HubChannel<'notes'> {
  readonly #incoming: Incoming;
  readonly #news: News;
  readonly #file: string;

  constructor(incoming: Incoming, data: Data, backup: Backup, news: News) {
    this.#incoming = incoming;
    this.#news = news;
    this.#file = join(data.path, 'notes.txt');
    writeFileSync(join(backup.path, 'starts.txt'), '${version} ', { flag: 'a' });
  }

  async handle(context: Context): Promise<Response> {
    const { request, identity, senderApp } = context;
    const state = await this.#incoming.consume(context);
    if (await this.#incoming.consume({ ...context }).catch(() => 'refused') !== 'refused') throw new Error('it knows a copy');
    if (state === undefined) return new Response('a page of its own');
    if (state instanceof Uint8Array) {
      state.reverse();
      return new Response(await this.#incoming.consume(context) as Uint8Array<ArrayBuffer>);
    }
    const [command, value] = state.split(' ');
    switch (command) {
      case 'context': return Response.json({ identity, senderApp, method: request.method, url: request.url, headers: [...request.headers], body: await request.text() });
      case 'version': return new Response('${version}', { headers: { 'x-version': '${version}' } });
      case 'slow': await new Promise((resolve) => setTimeout(resolve, 1500)); return new Response('${version}');
      case 'status': return new Response(null, { status: Number(value) });
      case 'large': return new Response(new Uint8Array(Number(value)));
      case 'crash': return process.exit(1);
      case 'fail': throw new Error('secret detail');
      case 'forward': return await this.#news.produce(context, 'who') ?? new Response('nobody');
      case 'read': return new Response(existsSync(this.#file) ? readFileSync(this.#file) : '');
      case 'escape':
        try {
          return new Response(readFileSync(join(this.#file, '../../../../sign-in.json')));
        } catch (error) {
          return new Response((error as NodeJS.ErrnoException).code);
        }
    }
    appendFileSync(this.#file, \`\${identity.user}: \${state}\\n\`);
    return new Response('saved');
  }
}
`,
});

/** One of a group. It fails if the message is for another one. */
const board = (name: string): Record<string, string> => ({
  'src/incoming.ts': incoming,
  'src/app.ts': `import type { Context } from '../config/context.ts';
import type { GroupChannel } from '../config/group-channel.ts';
import type { Incoming } from './incoming.ts';

export class Board implements GroupChannel<'news'> {
  readonly #incoming: Incoming;

  constructor(incoming: Incoming) {
    this.#incoming = incoming;
  }

  async handle(context: Context): Promise<Response> {
    const state = await this.#incoming.consume(context);
    console.log('${name} got', state);
    if (state === 'who') return new Response(\`\${context.identity.user} with \${context.senderApp}\`);
    if (state !== undefined && state !== '${name}') throw new Error('not for me');
    return new Response('${name}');
  }
}
`,
});

/** A computer whose user opened the notebook. */
async function start(t: TestContext): Promise<{ computer: Computer; apps: ListedApp[] }> {
  const computer = await Computer.start(t);
  await computer.publish([]);
  computer.page.user = { user: 'owner', email: 'owner@example.test' };
  await computer.open();
  const apps = [await computer.app(undefined, 'demo', demo), await computer.app(undefined, 'notebook', notebook('one'))];
  await computer.publish(apps);
  assert.match(await computer.update(), /app=demo[^]*app=notebook/);
  // It is subscribed only when the user opens it.
  await wait(500);
  // The connection is already open, because Google Drive was connected right after the sign-in.
  const subscribed = (): boolean => computer.page.relay.getWebSockets().some((socket) => (socket.deserializeAttachment() as { subscribed?: unknown }).subscribed !== undefined);
  assert.ok(!subscribed());
  await visit(computer, 'notebook', 'a page of its own');
  await until(subscribed);
  await computer.enter();
  return { computer, apps };
}

async function until(done: () => Promise<boolean> | boolean): Promise<void> {
  for (let count = 0; !await done(); count++) {
    assert.ok(count < 100, 'this takes too long');
    await wait(100);
  }
}

/** Opens the own page of an app. */
async function visit(computer: Computer, name: string, text: string): Promise<void> {
  await computer.enter(name);
  assert.equal((await computer.browser.send(computer.url('/notes/', name), own)).text, text);
}

/** Lets the demo app on this computer send something. */
const send = (computer: Computer, body: string, path = 'notes') => computer.browser.send(computer.url(`/notes/${path}`), { method: 'POST', body, ...own });
const log = (computer: Computer, name = 'launcher'): string => readFileSync(join(computer.home, 'logs', `${name}.log`), 'utf8');
const starts = (computer: Computer, app = 'notebook'): string => {
  const folders = join(computer.home, 'folders', app);
  return readdirSync(folders).map((name) => join(folders, name, 'starts.txt')).flatMap((file) => {
    try {
      return [readFileSync(file, 'utf8')];
    } catch {
      return [];
    }
  }).join();
};

test('an app sends text and bytes to the hub of a channel, and gets its answer', async (t) => {
  const { computer } = await start(t);
  assert.deepEqual(JSON.parse((await send(computer, 'context')).text), {
    identity: { user: 'owner', email: 'owner@example.test' }, senderApp: '@gunesis-game/demo', method: 'POST', url: computer.url('/notes/', 'notebook'), headers: [], body: '',
  });
  for (const text of ['tea ☕', '', 'cake']) assert.equal((await send(computer, text)).text, 'saved');
  assert.equal((await send(computer, 'read')).text, 'owner: tea ☕\nowner: \nowner: cake\n');
  // A program on the internet, where someone else signed in.
  const outside = await (await computer.page.post('notes', 'context', { user: 'ben', email: 'ben@example.test' })).json() as object;
  assert.deepEqual(outside, { identity: { user: 'ben', email: 'ben@example.test' }, method: 'POST', url: computer.url('/notes/', 'notebook'), headers: [], body: '' });
  assert.equal((await send(computer, 'abc', 'bytes')).text, 'abc');
  assert.equal((await send(computer, '', 'bytes')).text, '');
  assert.equal((await send(computer, 'version')).headers['x-version'], 'one');
  // Any answer is an answer, also one with an error status.
  for (const status of [204, 404, 500, 502, 503]) assert.equal((await send(computer, `status ${status}`)).status, status);
  assert.equal((await send(computer, 'large 3000000')).text.length, 3_000_000);
  assert.equal((await send(computer, 'escape')).text, 'ERR_ACCESS_DENIED');
  // These are no answers, and the app that sent the message finds out.
  for (const text of [`large ${16 * 1024 * 1024}`, 'fail']) {
    const failed = await send(computer, text);
    assert.deepEqual([failed.status, failed.text], [599, 'the channel "notes" gave no answer: every subscriber failed or stopped'], text);
  }
  assert.match((await send(computer, 'x'.repeat(15 * 1024 * 1024 + 1))).text, /too large/);
  assert.equal((await send(computer, 'who', 'news')).text, 'nobody');
  // It starts again after it stopped, with the same folders, and its own pages come from the same instance.
  assert.equal(starts(computer), 'one ');
  assert.equal((await send(computer, 'crash')).status, 599);
  assert.match((await send(computer, 'read')).text, /tea/);
  await visit(computer, 'notebook', 'a page of its own');
  assert.equal(starts(computer), 'one one ');
  // An app cannot send as someone else, or something that is no text or bytes.
  assert.equal((await send(computer, 'context', 'lie')).status, 500);
  assert.equal((await send(computer, 'context', 'wrong')).status, 500);
  // One that sends to a channel that it did not declare is stopped.
  assert.notEqual((await send(computer, '', 'steal')).text, 'undefined owner');
  assert.match(log(computer, 'demo'), /a message for a channel that it did not declare/);
  assert.equal((await send(computer, '', '')).text, 'undefined owner');
  // All of that went over one connection, the messages and the answers.
  assert.equal(computer.page.requests.filter((request) => request === 'UPGRADE /relay').length, 1);
});

test('says that no answer came, and recovers', async (t) => {
  const { computer } = await start(t);
  const pending = send(computer, 'slow');
  await wait(300);
  computer.page.dropConnections();
  assert.equal((await pending).status, 599);
  await until(async () => (await send(computer, 'version')).text === 'one');
});

test('replaces the app that is subscribed, and never runs two', async (t) => {
  const { computer, apps } = await start(t);
  const pending = send(computer, 'slow');
  await wait(700);
  const two = await computer.app(undefined, 'notebook', notebook('two'));
  await computer.publish([apps[0], two]);
  await computer.update();
  const next = send(computer, 'version');
  assert.equal((await pending).text, 'one');
  assert.equal((await next).text, 'two');
  assert.equal(starts(computer), 'one two ');
  // One that cannot be installed does not end the one that runs.
  const broken = await computer.app(undefined, 'notebook', notebook('three'));
  await computer.publish([apps[0], broken]);
  computer.page.files.delete(`/npm/${broken.package}/-/notebook-${broken.version}.tgz`);
  assert.match(await computer.update(), /The apps could not be updated/);
  assert.equal((await send(computer, 'version')).text, 'two');
  // A second hub gets no messages, and still shows its own pages.
  const another = await computer.app(undefined, 'another', notebook('four'));
  await computer.publish([apps[0], two, another]);
  await computer.update();
  await visit(computer, 'another', 'a page of its own');
  await until(() => log(computer).includes('another gets no messages'));
  assert.equal((await send(computer, 'version')).text, 'two');
  // Also not by itself when the first is gone, because it has other folders.
  const last = send(computer, 'slow');
  await wait(300);
  await computer.publish([apps[0], another]);
  await computer.update();
  assert.equal((await last).text, 'two');
  await until(async () => (await send(computer, 'version')).text === 'nobody');
  // What is in the folders of an app stays when the app is gone.
  assert.deepEqual(readdirSync(join(computer.home, 'folders')).sort(), ['another', 'notebook']);
  // Every update of the list starts the apps from another folder.
  assert.equal(starts(computer), 'one two two ');
  // A new version of an app can be on another channel.
  const moved = await computer.app(undefined, 'another', board('another'));
  await computer.publish([apps[0], moved]);
  await computer.update();
  await visit(computer, 'another', 'another');
  await until(async () => (await send(computer, 'another', 'news')).text === 'another');
});

test('two computers with different users are on the same channels', async (t) => {
  const { computer, apps } = await start(t);
  const boards = [await computer.app(undefined, 'board-a', board('board-a')), await computer.app(undefined, 'board-b', board('board-b'))];
  const all = [...apps, ...boards];
  await computer.publish(all);
  await computer.update();
  const other = await Computer.start(t, computer.page);
  // Really the port is the same on every computer. Here both are on this one, so the second gets a list with its own.
  computer.page.user = { user: 'u1', email: 'ann@example.test' };
  await other.publish(all.map((listed) => ({ ...listed, pathUrl: listed.pathUrl.replace(`:${computer.port}`, `:${other.port}`) })));
  await other.open();
  // This user opens the hub too, which gets no messages, because it is subscribed on the first computer.
  await visit(other, 'notebook', 'a page of its own');
  await until(() => log(other).includes('notebook gets no messages'));
  await other.enter();
  assert.equal((await send(other, 'tea')).text, 'saved');
  assert.equal((await send(computer, 'read')).text, 'u1: tea\n');
  // Every app of a group gets the message, also two on one computer. The first that does not fail answers.
  await visit(computer, 'board-a', 'board-a');
  await visit(computer, 'board-b', 'board-b');
  await visit(other, 'board-b', 'board-b');
  await until(async () => (await send(other, 'board-a', 'news')).text === 'board-a');
  await until(() => [log(computer, 'board-a'), log(computer, 'board-b'), log(other, 'board-b')].every((text) => text.includes('got board-a')));
  assert.equal((await send(computer, 'board-b', 'news')).text, 'board-b');
  assert.equal((await send(computer, 'nobody else', 'news')).status, 500);
  // What an app sends because of a message comes from the user where it runs, and not from who sent that message.
  assert.equal((await send(other, 'who', 'news')).text, 'u1 with @gunesis-game/demo');
  assert.equal((await send(other, 'forward')).text, 'owner with @gunesis-game/notebook');
  // The computer with the hub goes away. Nobody takes over by itself.
  await computer.stop();
  const before = Date.now();
  assert.equal((await send(other, 'read')).text, 'nobody');
  assert.ok(Date.now() - before < 5000);
});
