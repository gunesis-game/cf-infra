import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Computer } from './computer.ts';
import { FakeBrowser } from './fake-browser.ts';

const own = { headers: { 'sec-fetch-site': 'same-origin' } };
const source = (body: string, top = ''): string => `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
${top}
export class App implements Bootstrap {
  async handle({ request, identity, logger }: Context): Promise<Response> {
    const path = new URL(request.url).pathname.slice('/notes/'.length);
    ${body}
  }
}
`;

test('signs the user in and runs an app with the contract\'s capabilities', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([await computer.app()]);
  const page = await computer.open();
  assert.match(page, /ann@example\.test/);
  assert.match(page, /demo<\/a> <small>1\.0\.1/);

  const cookie = await computer.enter();
  const { status, text } = await computer.browser.send(computer.url('/notes/a?b=1'), {
    method: 'POST', body: 'data', headers: { ...own.headers, cookie: `a=1; ${cookie}; b=2` },
  });
  assert.equal(status, 200);
  const { headers, ...answer } = JSON.parse(text);
  assert.ok(headers.includes('sec-fetch-site'));
  assert.deepEqual(answer, {
    text: `hello ann@example.test!${sep}`, user: 'u1', rest: ['senderApp'], cookie: 'a=1; b=2', body: 'data',
    url: computer.url('/notes/a?b=1'), mount: { pathUrl: computer.url('/notes/') },
  });
  assert.match(readFileSync(join(computer.home, 'logs/demo.log'), 'utf8'), /from the app/);
  if (process.platform !== 'win32') assert.equal(statSync(join(computer.home, 'sign-in.json')).mode & 0o077, 0);
});

test('opens an address inside an app, also in a browser that only knows the launcher', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([await computer.app(source('return new Response(request.url);'))]);
  await computer.open();
  const address = computer.url('/notes/x?y=1&z=%2F');
  const opened = await computer.browser.open(address);
  assert.deepEqual([opened.text, opened.address], [address, address]);
  // Never to another host.
  const { headers } = await computer.browser.send(computer.local('/open?app=demo&to=//evil.test/'), own);
  assert.equal((await computer.browser.send(headers.location!)).headers.location, computer.url(''));
  for (const path of ['/other/', '/notes', '/']) assert.equal((await computer.browser.open(computer.url(path))).status, 404, path);
  assert.equal((await computer.browser.open(computer.url('/notes/', 'unknown'))).status, 404);
});

test('refuses other websites, other browsers and other host names', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([await computer.app(source('return new Response("secret");')), await computer.app(source('return new Response("secret");'), 'other')]);
  await computer.open();
  const cookie = await computer.enter();
  const stranger = new FakeBrowser();
  const status = async (browser: FakeBrowser, address: string, options = {}): Promise<number> => (await browser.send(address, options)).status;

  assert.equal(await status(computer.browser, computer.url('/notes/'), own), 200);
  assert.equal(await status(stranger, computer.url('/notes/'), own), 403);
  assert.equal((await stranger.open(computer.url('/notes/'))).status, 403);
  for (const path of ['/', '/open?app=demo', '/sign-in', '/signed-in?code=a&state=b', '/enter?key=wrong', '/enter']) {
    assert.equal(await status(stranger, computer.local(path), own), 403, path);
  }
  for (const path of ['/update', '/restart', '/stop']) assert.equal(await status(stranger, computer.local(path), { method: 'POST', ...own }), 403, path);
  // The cookie of one app does not open another.
  assert.equal(await status(stranger, computer.url('/notes/', 'other'), { headers: { ...own.headers, cookie } }), 403);
  // Another site makes the request, with the cookie.
  for (const site of ['cross-site', 'same-site']) {
    assert.equal(await status(computer.browser, computer.url('/notes/'), { headers: { 'sec-fetch-site': site, 'sec-fetch-mode': 'cors' } }), 403);
    const form = { 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    assert.equal(await status(computer.browser, computer.url('/notes/'), { method: 'POST', headers: form }), 403);
    assert.equal(await status(computer.browser, computer.local('/stop'), { method: 'POST', headers: form }), 403);
  }
  // A host name of someone else that points to this computer.
  for (const host of [`evil.test:${computer.port}`, `demo.localhost.evil.test:${computer.port}`, `a.demo.localhost:${computer.port}`, 'demo.localhost', `localhost:${computer.port}`]) {
    assert.equal(await status(computer.browser, computer.url('/notes/'), { headers: { ...own.headers, host, cookie } }), 404, host);
  }
  // A key works once.
  const { headers } = await computer.browser.send(computer.local('/open?app=demo'), own);
  assert.equal(await status(computer.browser, headers.location!), 303);
  assert.equal(await status(computer.browser, headers.location!), 403);
});

test('an app can only read what is installed', async (t) => {
  const computer = await Computer.start(t);
  const secret = join(computer.home, 'sign-in.json');
  await computer.publish([await computer.app(source(`
    const attempts: Record<string, () => unknown> = {
      own: () => readFileSync(join(process.cwd(), 'package.json')),
      token: () => readFileSync(${JSON.stringify(secret)}),
      home: () => readdirSync(${JSON.stringify(homedir())}),
      write: () => writeFileSync(join(process.cwd(), 'x'), ''),
      program: () => execFileSync(process.execPath, ['--version']),
      worker: () => new Worker('1', { eval: true }),
      network: () => new Promise((resolve, reject) => connect(${computer.port}, '127.0.0.1').on('connect', resolve).on('error', reject)),
    };
    const results: Record<string, unknown> = { secret: process.env.SECRET ?? 'absent' };
    for (const [name, attempt] of Object.entries(attempts)) results[name] = await Promise.resolve().then(attempt).then(() => 'allowed', (error) => error.code);
    return Response.json(results);`, `import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';`))]);
  await computer.open();
  assert.ok(existsSync(secret));
  const { own: ownFolder, secret: variable, ...others } = JSON.parse((await computer.browser.open(computer.url('/notes/'))).text);
  assert.equal(ownFolder, 'allowed');
  assert.equal(variable, 'absent');
  for (const [name, result] of Object.entries(others)) {
    // Node.js refuses the network since version 25.
    if (name === 'network' && Number.parseInt(process.versions.node) < 25) continue;
    assert.equal(result, 'ERR_ACCESS_DENIED', name);
  }
});

test('survives everything that an app does wrong', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([await computer.app(source(`
    if (path === 'throw') throw new Error('secret detail');
    if (path === 'nothing') return undefined as unknown as Response;
    if (path === 'exit') process.exit(3);
    if (path === 'forgotten') void Promise.reject(new Error('forgotten'));
    // It can guess the number of the request.
    if (path === 'lie') for (let id = 1; id < 20; id++) process.send!({ type: 'head', id, status: -1, headers: [] });
    if (path === 'noise') for (const noise of [null, 7, {}, { type: 'head', id: 'x' }, { type: 'part' }]) process.send!(noise);
    if (path === 'broken') return new Response(new ReadableStream({ pull(stream) { stream.error(new Error('halfway')); } }));
    return new Response('fine');`))]);
  await computer.open();
  await computer.enter();
  const get = (path: string) => computer.browser.send(computer.url(`/notes/${path}`), own);
  const failed = await get('throw');
  assert.equal(failed.status, 500);
  assert.doesNotMatch(failed.text, /secret/);
  assert.equal((await get('nothing')).status, 500);
  assert.equal((await get('forgotten')).text, 'fine');
  await assert.rejects(get('broken'));
  assert.equal((await get('lie')).status, 502);
  assert.equal((await get('')).text, 'fine');
  await get('noise');
  assert.equal((await get('')).text, 'fine');
  assert.equal((await get('exit')).status, 502);
  assert.equal((await get('')).text, 'fine');
  assert.match(readFileSync(join(computer.home, 'logs/demo.log'), 'utf8'), /secret detail[\s\S]*forgotten/);
});

test('passes on bodies of any kind, and stops when the browser does', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([await computer.app(source(`
    if (path === 'echo') return new Response(await request.arrayBuffer(), { headers: [['set-cookie', 'a=1'], ['set-cookie', 'b=2'], ['content-length', '3']] });
    if (path === 'empty') return new Response(null, { status: 204 });
    if (path === 'state') return new Response(state);
    return new Response(new ReadableStream({
      async pull(stream) {
        state = 'sending';
        stream.enqueue(new Uint8Array(65536));
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
      cancel() { state = 'cancelled'; },
    }));`, 'let state = "new";'))]);
  await computer.open();
  const cookie = await computer.enter();
  const body = Buffer.alloc(3_000_000, 'abc');
  const echo = await computer.browser.send(computer.url('/notes/echo'), { method: 'PUT', body, ...own });
  assert.ok(echo.text === body.toString());
  assert.deepEqual(echo.headers['set-cookie'], ['a=1', 'b=2']);
  assert.equal((await computer.browser.send(computer.url('/notes/empty'), own)).status, 204);
  assert.equal((await computer.browser.send(computer.url('/notes/echo'), { method: 'POST', body: Buffer.alloc(17 * 1024 * 1024), ...own })).status, 413);
  await new Promise<void>((resolve, reject) => {
    const options = { host: '127.0.0.1', port: computer.port, path: '/notes/endless', headers: { host: `demo.localhost:${computer.port}`, cookie } };
    request(options, (response) => response.once('data', () => {
      response.destroy();
      resolve();
    })).on('error', reject).end();
  });
  await wait(300);
  assert.equal((await computer.browser.send(computer.url('/notes/state'), own)).text, 'cancelled');
});

test('keeps the user signed in after a restart, until Access refuses', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([await computer.app(source('return new Response("fine");'))]);
  computer.page.lifetime = 0;
  await computer.open();
  await computer.stop();
  computer.page.requests.length = 0;
  await computer.open();
  assert.ok(!computer.page.requests.includes('GET /authorize'));
  await computer.enter();
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'fine');
  computer.page.allowed = false;
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).status, 401);
  assert.ok(!existsSync(join(computer.home, 'sign-in.json')));
  const refused = await computer.browser.open(computer.local('/'));
  assert.equal(refused.status, 502);
  assert.match(refused.text, /access_denied/);
  computer.page.allowed = true;
  assert.match(await computer.settled(), /ann@example/);
});

test('updates apps while it runs, and removes old ones', async (t) => {
  const computer = await Computer.start(t);
  const slow = source('if (path === "slow") await new Promise((resolve) => setTimeout(resolve, 2000)); return new Response("one");');
  await computer.publish([await computer.app(slow), await computer.app(undefined, 'other')]);
  assert.match(await computer.open(), /other/);
  await computer.enter();
  const pending = computer.browser.send(computer.url('/notes/slow'), own);
  await wait(700);
  await computer.publish([await computer.app(source('return new Response("two");'))]);
  const page = await computer.update();
  assert.match(page, /1\.0\.2/);
  assert.doesNotMatch(page, /other/);
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'two');
  assert.equal((await pending).text, 'one');
  await computer.stop();
  await computer.open();
  // There is one project, with one version of everything.
  const launcher = `cf-infra-launcher@${computer.launcher.version}`;
  await computer.cleaned(launcher, 'demo@1.0.2', 'lib@1.0.0');
  // Also without a start.
  await computer.publish([await computer.app(source('return new Response("three");'))]);
  await computer.update();
  await computer.enter();
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'three');
  await computer.cleaned(launcher, 'demo@1.0.3', 'lib@1.0.0');
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'three');
});

test('an update only starts the apps again that it changes, also if only a dependency is new', async (t) => {
  const computer = await Computer.start(t);
  const body = source('return new Response(`${process.pid}${suffix}`);', "import { suffix } from '@gunesis-game/lib';");
  const other = await computer.app(body, 'other');
  await computer.publish([await computer.app(body), other]);
  await computer.open();
  const answer = async (name: string): Promise<string> => (await computer.browser.open(computer.url('/notes/', name))).text;
  const first = { demo: await answer('demo'), other: await answer('other') };
  assert.match(first.other, /^\d+!$/);

  await computer.publish([await computer.app(body), other]);
  await computer.update();
  const second = { demo: await answer('demo'), other: await answer('other') };
  assert.notEqual(second.demo, first.demo);
  assert.equal(second.other, first.other);

  const { root } = await computer.fixtures.installed();
  const lib = join(root, 'node_modules/@gunesis-game/lib');
  computer.fixtures.manifest(lib, (manifest) => Object.assign(manifest, { version: '1.1.0' }));
  computer.fixtures.write(lib, { 'suffix.js': "export const suffix = '?';\n" });
  await computer.page.registry.publish(lib);
  await computer.publish([other]);
  await computer.update();
  assert.match(await answer('other'), /^\d+\?$/);
});

test('keeps what runs when an update cannot be installed', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([await computer.app(source('return new Response("one");'))]);
  await computer.open();
  await computer.enter();
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'one');
  await computer.publish([await computer.app(source('return new Response("two");'))]);
  const { files } = computer.page;
  const archive = '/npm/@gunesis-game/demo/-/demo-1.0.2.tgz';
  const good = files.get(archive)!;
  files.delete(archive);
  assert.match(await computer.update(), /The apps could not be updated: pnpm install failed/);
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'one');
  files.set(archive, good);
  assert.doesNotMatch(await computer.update(), /could not be updated/);
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'two');
});

test('updates itself at the start, and then goes on', async (t) => {
  const computer = await Computer.start(t);
  const next = await Computer.pack(computer.page, computer.port, { newer: true });
  await computer.publish([await computer.app()], next);
  const { text } = await computer.run();
  // The old launcher stops as soon as the user has signed in, also while the browser waits.
  await computer.browser.open(computer.address(text)).catch(() => {});
  const log = (): string => readFileSync(join(computer.home, 'logs/launcher.log'), 'utf8');
  for (let count = 0; log().match(/The apps are running/g)?.length !== 2; count++) {
    assert.ok(count < 100);
    await wait(100);
  }
  assert.equal(JSON.parse(readFileSync(join(computer.project, 'node_modules', next.name, 'package.json'), 'utf8')).version, next.version);
  // In the same tab, without a second one.
  assert.match(await computer.settled(), /open\?app=demo/);
  assert.equal(log().match(/open this address/g)?.length, 1);
  assert.match(await computer.open(), /open\?app=demo/);
});

test('tells the user about a new launcher, and restarts when the user wants that', async (t) => {
  const computer = await Computer.start(t);
  const app = await computer.app(source('return new Response("fine");'));
  await computer.publish([app]);
  const ready = /new version of the launcher is ready/;
  assert.doesNotMatch(await computer.open(), ready);
  await computer.enter();
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'fine');
  // Twice, because a launcher that was restarted can do it again.
  for (const newer of [1, 2]) {
    const before = computer.installed();
    const next = await Computer.pack(computer.page, computer.port, { newer });
    await computer.publish([app], next);
    // As if pnpm last removed something long ago, because it does that by itself after a week.
    const state = join(computer.project, 'node_modules/.modules.yaml');
    const old = readFileSync(state, 'utf8').replace(/("prunedAt": )"[^"]*"/, '$1"Mon, 01 Jan 2024 00:00:00 GMT"');
    assert.match(old, /2024/);
    writeFileSync(state, old);
    assert.match(await computer.update(), ready);
    // The launcher that runs is still there, and starts the app from its own files.
    await wait(1000);
    for (const name of before) assert.ok(computer.installed().includes(name), name);
    assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'fine');
    const { text } = await computer.browser.send(computer.local('/restart'), { method: 'POST', ...own });
    assert.match(text, /starts again/);
    await wait(3000);
    assert.doesNotMatch(await computer.settled(), ready);
    // The browser is still known.
    assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'fine');
    await computer.cleaned(`cf-infra-launcher@${next.version}`, 'demo@1.0.1', 'lib@1.0.0');
  }
});

test('runs once, and says why it cannot start', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([]);
  assert.match(await computer.open(), /There are no apps yet/);
  const again = await computer.run();
  assert.equal(again.failed, false);
  assert.match((await computer.browser.open(computer.address(again.text))).text, /ann@example/);
  assert.doesNotMatch(readFileSync(join(computer.home, 'logs/launcher.log'), 'utf8'), /key=[\w-]/);
  await computer.stop();
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(computer.port, '127.0.0.1', resolve));
  t.after(() => server.close());
  const blocked = await computer.run();
  assert.equal(blocked.failed, true);
  assert.match(blocked.text, /Another program uses port/);
});

test('runs once when it is started several times at the same moment, also after it was stopped by force', async (t) => {
  const computer = await Computer.start(t);
  await computer.publish([]);
  // What a launcher that was stopped by force leaves behind on Linux.
  if (process.platform !== 'win32') writeFileSync(join(computer.home, 'launcher.sock'), '');
  const starts = await Promise.all(Array.from({ length: 4 }, () => computer.run()));
  for (const { text, failed } of starts) {
    assert.equal(failed, false, text);
    assert.equal((await computer.browser.open(computer.address(text))).status, 200, text);
  }
});
