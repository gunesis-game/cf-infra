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

test('install current and retained GitHub Packages contract versions from the same snapshot', {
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
  // Regression fixture from 76c8a8d, with the importer changed to production dependencies.
  // Its portable digest is fixed independently of today's converter and package metadata.
  const historical = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      '@gunesis-game/pnpm-plugin-cf-infra':
        specifier: 0.6.2
        version: 0.6.2

packages:

  '@gunesis-game/pnpm-plugin-cf-infra@0.6.2':
    resolution: {integrity: sha512-iA5rqegyACtuTT0/SyoZpxbeEsraeobQEmdhDlVCyAIx8+Fv9u9FeBciQJFSZ39EjcM3vQx4St91LT6EgyOo/Q==, tarball: https://npm.pkg.github.com/download/@gunesis-game/pnpm-plugin-cf-infra/0.6.2/eafdd3c0a98de58615a776c8a6e9a1dc466bb976}
    engines: {node: '>=26 <27', pnpm: '>=12 <13'}

snapshots:

  '@gunesis-game/pnpm-plugin-cf-infra@0.6.2': {}
`;
  const previous = { name, version: '0.6.2', integrity: historical.match(/integrity: (sha512-[^,]+)/)![1] };
  const previousHash = 'a6a7999991430a39992585e8524966e912054d46fad8d56f05d72d006806eeca';
  const assets = join(root, 'assets');
  await snapshot([], 'https://packages.gunesis.net', assets, token, fetch, [release], undefined, undefined,
    new RetainedReleases([previous]), new RetainedLockfiles([{ source, sha256 }, { source: historical, sha256: previousHash }]));
  const plan = new RegistryAssetPlan();
  await plan.read(assets);
  assert.deepEqual(JSON.parse(plan.bytesAt('/catalogue.json')!.toString()), []);
  const metadata = JSON.parse(plan.bytesAt('/' + name)!.toString());
  assert.equal(metadata['dist-tags'].latest, version);
  assert.deepEqual(Object.keys(metadata.versions).sort(), [previous.version, version].sort());
  const result = await new RegistryRehearsal().run(plan, join(root, 'replay'), [{
    ...release, entry: 'pnpmfile.mjs', lockSha256: sha256, lockPath: '/locks/' + sha256 + '.yaml',
  }, {
    ...previous, entry: 'pnpmfile.mjs', lockSha256: previousHash, lockPath: '/locks/' + previousHash + '.yaml',
  }]);
  assert.equal(result.archives, 2);
});
