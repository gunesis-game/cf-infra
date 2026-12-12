import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AppInstaller } from '../src/app-installer.ts';
import { CloudflareApi } from '../src/cloudflare-api.ts';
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
      const { root, packageDir } = await fixtures.installed(undefined, release.name);
      if (release.name.endsWith('lib-x')) fixtures.manifest(packageDir, (manifest) => { delete manifest.exports; });
      if (release.name.endsWith('lib-x')) rmSync(join(packageDir, 'config'), { recursive: true });
      if (release.name.endsWith('broken')) fixtures.manifest(packageDir, (manifest) => { manifest.bin = 'x'; });
      return callback(root);
    },
  } as Pick<AppInstaller, 'use'> as AppInstaller;
  const run = (buildId = 'b1') => new Delivery(
    new Registry('Gunesis-Game', 'token', cloudflare.fetch),
    installer,
    new ContractChecker(fixtures.contractDir),
    new WorkerBuilder(fixtures.hostDir),
    dryRun ? undefined : new WorkerPlatform(new CloudflareApi('acc', 'token', cloudflare.fetch), 'cf-infra apps'),
    buildId,
  ).run();
  return { cloudflare, installs, run };
}

test('delivers a compliant app behind Access, and does nothing the second time', async (t) => {
  const { cloudflare, installs, run } = setup(t);
  assert.deepEqual(await run(), [{ subject: '@gunesis-game/demo@1.0.0', status: 'delivered', details: ['https://demo.org.workers.dev'] }]);
  // Access comes before the URL.
  assert.deepEqual(cloudflare.changes, ['POST /storage/kv/namespaces', 'PUT /workers/scripts/demo', 'POST /access/apps', 'POST /workers/scripts/demo/subdomain']);
  assert.deepEqual(cloudflare.access[0].destinations, [{ type: 'worker', worker_id: 'id-demo' }]);
  assert.deepEqual(cloudflare.access[0].policies, [{ id: 'p1', precedence: 1 }]);
  const metadata = await cloudflare.metadata();
  assert.ok(cloudflare.uploads[0].has(metadata.main_module));
  assert.deepEqual(metadata.bindings, [{ type: 'kv_namespace', name: 'KV', namespace_id: 'n1' }]);

  cloudflare.changes.length = 0;
  assert.equal((await run())[0].status, 'up to date');
  assert.deepEqual([cloudflare.changes, installs.length], [[], 1]);

  assert.equal((await run('b2'))[0].status, 'delivered');
  cloudflare.packages.demo = '1.1.0';
  assert.equal((await run('b2'))[0].subject, '@gunesis-game/demo@1.1.0');
  assert.deepEqual(cloudflare.changes, ['PUT /workers/scripts/demo', 'PUT /workers/scripts/demo']);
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
  for (const policies of [[], [{ id: 'p', name: 'cf-infra apps', decision: 'bypass' }]]) {
    cloudflare.policies = policies;
    assert.match((await run())[0].details[0], /no reusable Access policy named "cf-infra apps"/);
  }
  assert.deepEqual(cloudflare.changes, []);
});

test('never takes over a Worker it does not own, and stops at the limit', async (t) => {
  const { cloudflare, run } = setup(t);
  cloudflare.scripts.push({ id: 'demo', tag: 'x', tags: [], enabled: true });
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
  assert.deepEqual(outcomes.map(({ subject, status }) => [subject, status]), [['demo', 'orphaned']]);
  assert.equal(new Report(outcomes).failed(), false);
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
