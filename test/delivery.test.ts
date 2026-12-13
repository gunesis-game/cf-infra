import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AppInstaller } from '../src/app-installer.ts';
import { CloudflareApi } from '../src/cloudflare-api.ts';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { ContractChecker } from '../src/contract-checker.ts';
import { Delivery } from '../src/delivery.ts';
import { Registry } from '../src/registry.ts';
import { Report } from '../src/report.ts';
import { WorkerBuilder } from '../src/worker-builder.ts';
import { WorkerPlatform } from '../src/worker-platform.ts';
import { FakeCloudflare } from './fake-cloudflare.ts';
import { Fixtures } from './fixtures.ts';

function setup(t: TestContext, { dryRun = false } = {}) {
  const fixtures = new Fixtures(t);
  const cloudflare = new FakeCloudflare();
  cloudflare.packages = { demo: '1.0.0' };
  const installs: string[] = [];
  const installer = {
    use: async (release, callback) => {
      installs.push(release.name);
      const { root, packageDir } = release.name.endsWith('stateful')
        ? await fixtures.installedStateful(release.name)
        : release.name.includes('store')
          ? await fixtures.installedStore(release.name)
          : await fixtures.installed(undefined, release.name);
      if (release.name.endsWith('lib-x')) fixtures.manifest(packageDir, (manifest) => { delete manifest.cfInfra; });
      if (release.name.endsWith('broken')) fixtures.manifest(packageDir, (manifest) => { manifest.bin = 'x'; });
      if (release.name.endsWith('slashes')) fixtures.manifest(packageDir, (manifest) => { manifest.cfInfra.pathUrl = 'https://app.invalid//other.example/'; });
      return callback(root);
    },
  } as Pick<AppInstaller, 'use'> as AppInstaller;
  const run = (buildId = 'b1') => new Delivery(
    new Registry('Gunesis-Game', 'token', cloudflare.fetch),
    installer,
    new ContractChecker(check, wiring),
    new WorkerBuilder(fixtures.hostDir),
    dryRun ? undefined : new WorkerPlatform(cloudflare, 'cf-infra-apps'),
    buildId,
  ).run();
  return { cloudflare, installs, run };
}

test('delivers a compliant app behind Access, and does nothing the second time', async (t) => {
  const { cloudflare, installs, run } = setup(t);
  assert.deepEqual(await run(), [{ subject: '@gunesis-game/demo@1.0.0', status: 'delivered', details: ['https://cf-infra-demo.org.workers.dev/notes/'] }]);
  // Access comes before the URL.
  assert.deepEqual(cloudflare.changes, ['PUT /workers/scripts/cf-infra-demo', 'POST /access/apps', 'POST /workers/scripts/cf-infra-demo/subdomain']);
  assert.deepEqual(cloudflare.access[0].destinations, [{ type: 'worker', worker_id: 'id-cf-infra-demo' }]);
  assert.deepEqual(cloudflare.access[0].policies, [{ id: 'p1', precedence: 1 }]);
  const metadata = await cloudflare.metadata();
  assert.ok(cloudflare.uploads[0].has(metadata.main_module));
  assert.equal(metadata.bindings, undefined);

  cloudflare.changes.length = 0;
  assert.equal((await run())[0].status, 'up to date');
  assert.deepEqual([cloudflare.changes, installs.length], [[], 1]);

  assert.equal((await run('b2'))[0].status, 'delivered');
  cloudflare.packages.demo = '1.1.0';
  assert.equal((await run('b2'))[0].subject, '@gunesis-game/demo@1.1.0');
  assert.deepEqual(cloudflare.changes, ['PUT /workers/scripts/cf-infra-demo', 'PUT /workers/scripts/cf-infra-demo']);
});

test('builds the address into the Worker, and builds again when it changes', async (t) => {
  const { cloudflare, run } = setup(t);
  const main = async () => (cloudflare.uploads.at(-1)?.get('main.js') as Blob).text();
  await run();
  assert.match(await main(), /"https:\/\/cf-infra-demo\.org\.workers\.dev\/notes\/"\)/);
  assert.doesNotMatch(await main(), /app\.invalid/);
  cloudflare.subdomain = 'new';
  assert.equal((await run())[0].status, 'delivered');
  assert.match(await main(), /"https:\/\/cf-infra-demo\.new\.workers\.dev\/notes\/"/);
});

test('a declared path can never change the host', async (t) => {
  const { cloudflare, run } = setup(t);
  cloudflare.packages = { slashes: '1.0.0' };
  assert.deepEqual((await run())[0].details, ['https://cf-infra-slashes.org.workers.dev//other.example/']);
});

test('refuses an app that keeps data, also in a dry run', async (t) => {
  for (const dryRun of [false, true]) {
    const { cloudflare, run } = setup(t, { dryRun });
    cloudflare.packages = { stateful: '1.0.0' };
    assert.deepEqual(await run(), [{
      subject: '@gunesis-game/stateful', status: 'failed', details: ['the app keeps data, in Greetings; apps that keep data cannot be delivered yet'],
    }]);
    assert.deepEqual(cloudflare.changes, []);
  }
});

test('names the state store, also when its package is unchanged', async (t) => {
  const { cloudflare, installs, run } = setup(t);
  cloudflare.packages = { demo: '1.0.0', store: '1.0.0' };
  for (const status of ['delivered', 'up to date']) {
    const outcomes = await run();
    assert.deepEqual(outcomes.map((outcome) => [outcome.subject, outcome.status]), [
      ['@gunesis-game/demo@1.0.0', status], ['@gunesis-game/store@1.0.0', status], ['@gunesis-game/store@1.0.0', 'state store'],
    ]);
    assert.equal(new Report(outcomes).failed(), false);
  }
  assert.equal(installs.length, 2);
});

test('fails and names both packages if there are two state stores', async (t) => {
  for (const dryRun of [false, true]) {
    const { cloudflare, run } = setup(t, { dryRun });
    cloudflare.packages = { 'store-a': '1.0.0' };
    await run();
    cloudflare.packages = { 'store-a': '1.0.0', 'store-b': '2.0.0' };
    const outcomes = await run();
    const { subject, status, details } = outcomes.at(-1)!;
    assert.deepEqual([subject, status, details.slice(1)], ['state store', 'failed', ['@gunesis-game/store-a@1.0.0', '@gunesis-game/store-b@2.0.0']]);
    assert.equal(new Report(outcomes).failed(), true);
  }
});

test('repairs missing protection of an unchanged app', async (t) => {
  const { cloudflare, run } = setup(t);
  await run();
  cloudflare.access.length = 0;
  cloudflare.changes.length = 0;
  await run();
  assert.deepEqual(cloudflare.changes, ['POST /access/apps']);
});

test('one bad package does not stop the others', async (t) => {
  const { cloudflare, run } = setup(t);
  cloudflare.packages = { broken: '1.0.0', 'bad.name': '1.0.0', demo: '1.0.0', 'lib-x': '1.0.0' };
  const outcomes = await run();
  assert.deepEqual(outcomes.map(({ status }) => status), ['failed', 'not compliant', 'delivered', 'not an app']);
  assert.equal(new Report(outcomes).failed(), true);
});

test('changes nothing in a dry run', async (t) => {
  const { cloudflare, run } = setup(t, { dryRun: true });
  assert.equal((await run())[0].status, 'compliant');
  assert.deepEqual(cloudflare.changes, []);
});

test('uploads nothing without the Access policy', async (t) => {
  const { cloudflare, run } = setup(t);
  for (const policies of [
    [],
    [{ ...cloudflare.policies[0], decision: 'bypass' }],
    [{ ...cloudflare.policies[0], include: [{ everyone: {} }] }],
    [{ ...cloudflare.policies[0], require: [] }],
  ]) {
    cloudflare.policies = policies;
    assert.match((await run())[0].details[0], /no Google-only reusable Access policy named "cf-infra-apps"/);
  }
  assert.deepEqual(cloudflare.changes, []);
});

test('never takes over a Worker it does not own, and stops at the limit', async (t) => {
  const { cloudflare, run } = setup(t);
  cloudflare.scripts.push({ id: 'cf-infra-demo', tag: 'x', tags: [], enabled: true });
  assert.match((await run())[0].details[0], /already exists and does not belong/);
  cloudflare.scripts.splice(0, 1, ...Array.from({ length: 25 }, (_, i) => ({ id: `w${i}`, tag: `${i}`, tags: [], enabled: true })));
  assert.match((await run())[0].details[0], /already has 25 Workers/);
  assert.deepEqual(cloudflare.changes, []);
});

test('reports Workers whose package is gone, without deleting them', async (t) => {
  const { cloudflare, run } = setup(t);
  await run();
  cloudflare.packages = {};
  cloudflare.changes.length = 0;
  const outcomes = await run();
  assert.deepEqual(outcomes.map(({ subject, status }) => [subject, status]), [['cf-infra-demo', 'orphaned']]);
  assert.equal(new Report(outcomes).failed(), false);
  assert.deepEqual(cloudflare.changes, []);
});

test('the real client never writes while cost admission is blocked', async () => {
  const cloudflare = new FakeCloudflare();
  const api = new CloudflareApi('acc', 'token', cloudflare.fetch);
  assert.deepEqual(await api.call('GET', '/workers/scripts'), []);
  for (const method of ['POST', 'PUT'] as const) await assert.rejects(api.call(method, '/workers/scripts/x', {}), /Cost admission blocked/);
  assert.deepEqual(cloudflare.changes, []);
});

test('a live run stops at cost admission before it needs any credentials', () => {
  const { status, stderr } = spawnSync(process.execPath, ['--experimental-vm-modules', '--experimental-import-meta-resolve', join(import.meta.dirname, '../deliver.ts')], {
    encoding: 'utf8', env: { ...process.env, CF_INFRA_TOKEN: 'test-only-fake', CONFIRM: 'true', COST_APPROVED: 'true' },
  });
  assert.equal(status, 1);
  assert.match(stderr, /Cost admission blocked/);
});

test('refuses an Access application that is less strict than its own', async (t) => {
  const { cloudflare, run } = setup(t);
  await run();
  cloudflare.changes.length = 0;
  for (const change of [{ allowed_idps: [] }, { allowed_idps: ['google'], policies: [{ id: 'other' }] }]) {
    Object.assign(cloudflare.access[0], change);
    assert.match((await run())[0].details[0], /review it by hand/);
  }
  assert.deepEqual(cloudflare.changes, []);
});

test('API failures name the error but never the token', async () => {
  const cloudflare = new FakeCloudflare();
  await assert.rejects(new CloudflareApi('acc', 'top-secret', cloudflare.fetch).call('GET', '/unknown'), (error: Error) =>
    /Authentication error \(10000\).*permission/.test(error.message) && !error.message.includes('top-secret'));
});

test('a report cannot contain workflow commands', () => {
  const report = new Report([{ subject: 'a', status: 'not compliant', details: ['x\n::error::y'] }]);
  assert.doesNotMatch(report.text(), /::/);
});
