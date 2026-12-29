import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { PackageRegistry } from '../src/package-registry.ts';
import { Pnpm } from '../src/pnpm.ts';
import { ProjectBuilder } from '../src/project-builder.ts';
import type { Registry } from '../src/registry.ts';
import { FakeRegistry } from './fake-registry.ts';
import { Fixtures } from './fixtures.ts';

test('publishes exactly the versions that pnpm chose, also of what apps depend on', async (t) => {
  const registry = new FakeRegistry();
  const root = new Fixtures(t).dir({
    'old/package.json': '{"name":"@gunesis-game/lib","version":"1.0.0"}',
    'lib/package.json': '{"name":"@gunesis-game/lib","version":"1.1.0","secret":"not for users"}',
    'next/package.json': '{"name":"@gunesis-game/lib","version":"2.0.0"}',
    'demo/package.json': '{"name":"@gunesis-game/demo","version":"1.0.0","dependencies":{"@gunesis-game/lib":"^1.0.0"}}',
  });
  for (const folder of ['old', 'lib', 'next', 'demo']) await registry.publish(join(root, folder));
  const launcher = { name: '@gunesis-game/cf-infra-launcher', version: '0.0.0-v1', content: Buffer.from('launcher') };
  const builder = new ProjectBuilder(new PackageRegistry(registry as unknown as Registry, launcher), launcher, undefined, {}, 'https://page.test', '', new Pnpm());
  const app = { name: 'demo', package: '@gunesis-game/demo', version: '1.0.0', entry: 'app.ts', pathUrl: '', wiring: { takes: [], producers: [], folders: [] } };
  const { project, files } = await builder.build([app]);
  assert.deepEqual([...files.keys()].sort(), [
    '/npm/@gunesis-game/cf-infra-launcher', '/npm/@gunesis-game/cf-infra-launcher/-/cf-infra-launcher-0.0.0-v1.tgz',
    '/npm/@gunesis-game/demo', '/npm/@gunesis-game/demo/-/demo-1.0.0.tgz',
    '/npm/@gunesis-game/lib', '/npm/@gunesis-game/lib/-/lib-1.1.0.tgz',
  ]);
  const lib = JSON.parse(files.get('/npm/@gunesis-game/lib')!.toString());
  assert.deepEqual([lib['dist-tags'], Object.keys(lib.versions), lib.versions['1.1.0'].secret], [{ latest: '1.1.0' }, ['1.1.0'], undefined]);
  assert.equal(lib.versions['1.1.0'].dist.tarball, 'https://page.test/npm/@gunesis-game/lib/-/lib-1.1.0.tgz');
  // The lockfile has no address, so it works for every origin.
  assert.doesNotMatch(project['pnpm-lock.yaml'], /http/);
  assert.match(project['pnpm-workspace.yaml'], /'@gunesis-game': https:\/\/page\.test\/npm\//);
});
