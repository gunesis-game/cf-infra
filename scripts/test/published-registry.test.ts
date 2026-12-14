import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RegistryAssetPlan } from '../../src/registry-asset-plan.ts';
import { RegistryRehearsal } from '../../src/registry-rehearsal.ts';
import { PortableLockfile } from '../../src/portable-lockfile.ts';
import { RetainedLockfiles } from '../../src/retained-lockfiles.ts';
import { RetainedReleases } from '../../src/retained-releases.ts';
import { snapshot } from '../package-snapshot.ts';

test('replay the pinned GitHub Packages contract as a library with a retained lock', {
  skip: process.env.CF_INFRA_TEST_PUBLISHED !== '1', timeout: 360_000,
}, async t => {
  const token = process.env.GITHUB_TOKEN;
  assert.ok(token);
  const root = await mkdtemp(join(tmpdir(), 'published-registry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = '@gunesis-game/pnpm-plugin-cf-infra';
  const version = JSON.parse(await readFile('package.json', 'utf8')).devDependencies[name];
  // pnpm may prepend a separate package manager lock document.
  const source = (await readFile('pnpm-lock.yaml', 'utf8')).split(/^---\s*$/m).at(-1)!.trimStart()
    .replace('    devDependencies:', '    dependencies:');
  const integrity = source.split("  '" + name + '@' + version + "':")[1]?.match(/resolution: \{integrity: (sha512-[^,]+),/)?.[1];
  assert.ok(integrity);
  const release = { name, version, integrity };
  const lock = new PortableLockfile().convert(source, [release], release);
  const sha256 = createHash('sha256').update(lock).digest('hex');
  const assets = join(root, 'assets');
  await snapshot([], 'https://packages.gunesis.net', assets, token, fetch, [], undefined, undefined,
    new RetainedReleases([release]), new RetainedLockfiles([{ source, sha256 }]));
  const plan = new RegistryAssetPlan();
  await plan.read(assets);
  assert.deepEqual(JSON.parse(plan.bytesAt('/catalogue.json')!.toString()), []);
  const result = await new RegistryRehearsal().run(plan, join(root, 'replay'), [{
    ...release, entry: 'pnpmfile.mjs', lockSha256: sha256, lockPath: '/locks/' + sha256 + '.yaml',
  }]);
  assert.equal(result.archives, 1);
});
