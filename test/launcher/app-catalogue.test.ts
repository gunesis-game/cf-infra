import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { AppCatalogue } from '../../src/app-catalogue.ts';
import { ContractChecker } from '../../src/contract-checker.ts';
import type { ApprovedApp } from '../../src/approved-app.ts';
import { Fixtures } from '../fixtures.ts';

async function pack(t: TestContext, name = '@gunesis-game/demo', change: (fixtures: Fixtures, root: string) => void = () => {}, source?: string): Promise<ApprovedApp> {
  const fixtures = new Fixtures(t);
  const { root, packageDir } = await fixtures.installed(source, name);
  change(fixtures, root);
  const { compliant } = await new ContractChecker(check, wiring).check(packageDir);
  return new AppCatalogue(4100, '').describe(root, { name, version: '1.2.3', integrity: '' }, compliant!);
}

test('records package-relative entry and wiring without emitting modules', async (t) => {
  const { listed, release } = await pack(t);
  assert.deepEqual(release, { name: '@gunesis-game/demo', version: '1.2.3', integrity: '', entry: 'src/app.ts' });
  assert.deepEqual(listed, {
    name: 'demo', package: '@gunesis-game/demo', version: '1.2.3', pathUrl: 'http://demo.localhost:4100/notes/', wiring: { takes: ['Mount'], stateful: [], hydration: [] },
  });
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
  const { listed } = new AppCatalogue(4100, '').describe(root, { name: '@gunesis-game/demo', version: '1.0.0', integrity: '' }, compliant!);
  assert.deepEqual(listed.wiring, compliant!.wiring);
});
