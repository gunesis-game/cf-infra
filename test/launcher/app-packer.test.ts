import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { AppPacker } from '../../src/app-packer.ts';
import { ContractChecker } from '../../src/contract-checker.ts';
import type { PackedApp } from '../../src/packed-app.ts';
import { Fixtures } from '../fixtures.ts';

async function pack(t: TestContext, name = '@gunesis-game/demo', change: (fixtures: Fixtures, root: string) => void = () => {}, source?: string): Promise<PackedApp> {
  const fixtures = new Fixtures(t);
  const { root, packageDir } = await fixtures.installed(source, name);
  change(fixtures, root);
  const { compliant } = await new ContractChecker(check, wiring).check(packageDir);
  return new AppPacker(4100, '').pack(root, { name, version: '1.2.3', integrity: '' }, compliant!);
}

test('packs an app with its dependencies, as Node.js finds them', async (t) => {
  const { listed, content, release } = await pack(t);
  assert.deepEqual(release, { name: '@gunesis-game/demo', version: '1.2.3', integrity: '', entry: 'src/app.ts' });
  const sha256 = createHash('sha256').update(content).digest('hex');
  assert.deepEqual(listed, {
    name: 'demo', package: '@gunesis-game/demo', version: '1.2.3', file: `/apps/demo-${sha256.slice(0, 16)}.json`, sha256, pathUrl: 'http://demo.localhost:4100/notes/', wiring: { takes: ['Mount'], stateful: [], hydration: [] },
  });
  const { entry, modules } = JSON.parse(content);
  assert.equal(entry, 'app/node_modules/@gunesis-game/demo/src/app.ts.js');
  assert.ok(Object.hasOwn(modules, entry));
  assert.ok(Object.hasOwn(modules, 'app/node_modules/@gunesis-game/lib/node.js'));
  assert.ok(!Object.hasOwn(modules, 'app/node_modules/@gunesis-game/lib/worker.js'));
});

test('refuses what cannot run on a user\'s computer', async (t) => {
  const lib = (code: string) => (fixtures: Fixtures, root: string): void => fixtures.write(join(root, 'node_modules/@gunesis-game/lib'), { 'node.js': code, 'old.cjs': '', 'addon.node': '' });
  await assert.rejects(pack(t, undefined, lib("import './old.cjs';")), /not an ES module/);
  await assert.rejects(pack(t, undefined, lib("import './addon.node';")), /not an ES module/);
  await assert.rejects(pack(t, undefined, lib("import 'cloudflare:workers';")), /must not contain Cloudflare code/);
  await assert.rejects(pack(t, undefined, lib(`export const suffix = '${'x'.repeat(13 * 1024 * 1024)}';`)), /over the limit/);
  await assert.rejects(pack(t, '@gunesis-game/under_score'), /cannot be part of a host name/);
});

test('lists what the launcher needs to create the app', async (t) => {
  const { root, packageDir } = await new Fixtures(t).installedStateful();
  const { compliant } = await new ContractChecker(check, wiring).check(packageDir);
  const { listed } = new AppPacker(4100, '').pack(root, { name: '@gunesis-game/demo', version: '1.0.0', integrity: '' }, compliant!);
  assert.deepEqual(listed.wiring, compliant!.wiring);
});
