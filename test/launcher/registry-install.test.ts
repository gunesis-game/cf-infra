import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { snapshot } from '../../scripts/package-snapshot.ts';
import { RegistryRehearsal } from '../../src/registry-rehearsal.ts';
import { RegistryAssetPlan } from '../../src/registry-asset-plan.ts';

test('pnpm authenticates encoded metadata and tarball reads for a frozen snapshot', { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'registry-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = '@gunesis-game/demo';
  const version = '1.0.0';
  const entry = 'index.ts';
  const pnpm = process.env.npm_execpath!;
  assert.ok(pnpm);
  const run = async (cwd: string, args: string[], env: NodeJS.ProcessEnv) => {
    const js = /\.(?:c?js|mjs)$/i.test(pnpm);
    await promisify(execFile)(js ? process.execPath : pnpm, js ? [pnpm, ...args] : args, { cwd, env, timeout: 25_000 });
  };
  const project = join(root, 'source');
  await mkdir(project);
  await writeFile(join(project, 'package.json'), JSON.stringify({ name, version }));
  await writeFile(join(project, entry), 'export class Demo {}');
  const { PATH, Path, SystemRoot, WINDIR, HOME, USERPROFILE, TEMP, TMP, TMPDIR, LOCALAPPDATA, APPDATA } = process.env;
  await run(project, ['pack', '--offline', '--ignore-scripts'], { PATH, Path, SystemRoot, WINDIR, HOME, USERPROFILE, TEMP, TMP, TMPDIR, LOCALAPPDATA, APPDATA });
  const bytes = await readFile(join(project, (await readdir(project)).find(n => n.endsWith('.tgz'))!));
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const origin = 'https://packages.gunesis.net';
  const tarball = 'https://npm.pkg.github.com/download/demo/1';
  const upstream = (async (url: string) => url === tarball ? new Response(bytes) : Response.json({
    name, 'dist-tags': { latest: version }, time: { [version]: '2025-01-01T00:00:00.000Z' },
    versions: { [version]: { name, version, dist: { integrity, tarball } } },
  })) as typeof fetch;
  const source = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      '${name}':
        specifier: ${version}
        version: ${version}

packages:

  '${name}@${version}':
    resolution: {integrity: ${integrity}, tarball: ${tarball}}

snapshots:

  '${name}@${version}': {}
`;
  const assets = join(root, 'assets');
  await snapshot([{ name, version, entry, integrity }], origin, assets, 'fixture', upstream, [], new Map([[name, source]]));
  const plan = new RegistryAssetPlan();
  await plan.read(assets);
  const catalogue = JSON.parse(plan.bytesAt('/catalogue.json')!.toString());
  const result = await new RegistryRehearsal().run(plan, join(root, 'replay'), catalogue);
  assert.deepEqual(result, { apps: 1, metadata: 1, archives: 1 });
});
