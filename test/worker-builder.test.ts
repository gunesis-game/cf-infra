import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import type { CompliantApp } from '../src/compliant-app.ts';
import { ContractChecker } from '../src/contract-checker.ts';
import { WorkerBuilder } from '../src/worker-builder.ts';
import { Fixtures } from './fixtures.ts';

const address = new URL('https://demo.test/notes/');
const compliant = async (packageDir: string) => (await new ContractChecker(check, wiring).check(packageDir)).compliant as CompliantApp;

/** Runs the modules of a Worker in Node, which resolves relative imports like Workers does. */
async function start(t: TestContext, source?: string) {
  const fixtures = new Fixtures(t);
  const { root, packageDir } = await fixtures.installed(source);
  const builder = new WorkerBuilder(fixtures.hostDir);
  const modules = builder.build(root, await compliant(packageDir), address);
  const dir = fixtures.dir({ 'package.json': '{"type":"module"}', ...Object.fromEntries(modules) });
  const worker = (await import(pathToFileURL(join(dir, builder.mainModule)).href)).default;
  const env = {};
  const access = { getIdentity: async (): Promise<object | undefined> => ({ user_uuid: 'u1', email: 'a@example.test', name: 'A' }) };
  return { worker, env, access, modules };
}

test('a built Worker runs the app with the contract\'s capabilities', async (t) => {
  const info = t.mock.method(console, 'info', () => {});
  const { worker, env, access, modules } = await start(t);
  const request = new Request('https://demo.test/notes/a?b=1', {
    method: 'POST', body: 'data', headers: { 'cf-access-jwt-assertion': 'token', cookie: 'a=1; CF_Authorization=token; b=2' },
  });
  const response = await worker.fetch(request, env, { access });
  assert.deepEqual(await response.json(), {
    text: `hello a@example.test!${(await import('node:path')).sep}`, user: 'u1', rest: [], headers: ['content-type', 'cookie'], cookie: 'a=1; b=2', body: 'data',
    url: 'https://demo.test/notes/a?b=1', mount: { pathUrl: 'https://demo.test/notes/', state: 'stateless' },
  });
  assert.match(String(info.mock.calls[0].arguments[0]), /from the app/);
  assert.ok([...modules.keys()].every((name) => name.endsWith('.js')));
});

test('refuses requests without an Access user before the app runs', async (t) => {
  const { worker, env } = await start(t);
  for (const access of [undefined, { getIdentity: async () => undefined }, { getIdentity: async () => ({ common_name: 'service' }) }]) {
    assert.equal((await worker.fetch(new Request('https://demo.test/notes/fail'), env, { access })).status, 403);
  }
});

test('only gives the app requests below its path', async (t) => {
  t.mock.method(console, 'info', () => {});
  const { worker, env, access } = await start(t);
  const status = async (path: string) => (await worker.fetch(new Request(`https://demo.test${path}`), env, { access })).status;
  for (const path of ['/notes/', '/notes/a/b', '/other/../notes/']) assert.equal(await status(path), 200, path);
  for (const path of ['/', '/notes', '/notesx/', '/other/', '/notes/../', '/notes/%2e%2e/other', '//notes/']) assert.equal(await status(path), 404, path);
});

test('hides errors from the client and logs them', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const { worker, env, access } = await start(t);
  const response = await worker.fetch(new Request('https://demo.test/notes/fail'), env, { access });
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /secret/);
  assert.match(String(error.mock.calls[0].arguments[0]), /secret detail/);
});

test('rejects dependencies that cannot run as Worker modules', async (t) => {
  const fixtures = new Fixtures(t);
  for (const [line, expected] of [
    ["import { env } from 'cloudflare:workers';", /must not contain Cloudflare code/],
    ["import './missing.js';", /cannot be resolved|ENOENT/],
    ["import 'not-installed';", /imports "not-installed", which cannot be resolved/],
    ["import data from './data.json' with { type: 'json' };", /with attributes/],
    ["import './old.cjs';", /not an ES module/],
    ["await import('./data.json', { with: { type: 'json' } });", /uses import\(\)/],
    ["await import('cloudflare:workers');", /uses import\(\)/],
    ["// Loaded later.\nimport /* why */ ('./suffix.js');", /uses import\(\)/],
    ["const all = [...import('./suffix.js')];", /uses import\(\)/],
    ["const text = `${import('./suffix.js')}`;", /uses import\(\)/],
    ['const = 1;', /./],
  ] as [string, RegExp][]) {
    const { root, packageDir } = await fixtures.installed();
    fixtures.write(join(root, 'node_modules/@gunesis-game/lib'), { 'suffix.js': `${line}\nexport const suffix = '!';\n`, 'old.cjs': '', 'data.json': '{}' });
    const app = await compliant(packageDir);
    assert.throws(() => new WorkerBuilder(fixtures.hostDir).build(root, app, address), expected, line);
  }
});

test('rejects module formats in an app itself, which the contract leaves to this repository', async (t) => {
  const fixtures = new Fixtures(t);
  for (const [line, expected] of [
    ["import './old.cjs';", /not an ES module/],
    ["import data from './data.json' with { type: 'json' };", /with attributes/],
    ["await import('./data.json', { with: { type: 'json' } });", /uses import\(\)/],
  ] as [string, RegExp][]) {
    const { root, packageDir } = await fixtures.installed(`${line}\n${fixtures.app}`);
    fixtures.write(packageDir, { 'src/old.cjs': '', 'src/data.json': '{}' });
    const app = await compliant(packageDir);
    assert.throws(() => new WorkerBuilder(fixtures.hostDir).build(root, app, address), expected, line);
  }
});

test('accepts text that only looks like a dynamic import', async (t) => {
  const { modules } = await start(t, `// import('a')
/* import('b') */
import type { Bootstrap } from '../config/bootstrap.ts';
const loader = { text: "import('c')", pattern: /import('d')/, template: \`import('e')\`, url: import.meta.url };
export class App implements Bootstrap { async handle() { return new Response(loader.text); } }
`);
  assert.ok(modules.size > 1);
});

test('handles circular imports and leaves equal text in strings alone', async (t) => {
  const { worker, env, access } = await start(t, `import { a } from './a.ts';
import type { Bootstrap } from '../config/bootstrap.ts';
export class App implements Bootstrap { async handle() { return new Response("./a.ts" + a()); } }
`.replace("import { a } from './a.ts';", "import { greet as a } from './greet.ts';"));
  assert.equal(await (await worker.fetch(new Request('https://demo.test/notes/'), env, { access })).text(), './a.tshello undefined');
});
