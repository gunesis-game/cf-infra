import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { snapshot } from '../../scripts/package-snapshot.ts';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import { PnpmInstaller } from '../../src/launcher/pnpm-installer.ts';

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
  const metadata = await readFile(join(assets, name), 'utf8');
  const archive = await readFile(join(assets, 'tarballs', name, version + '.tgz'));
  const paths: string[] = [];
  const server = createServer((request, response) => {
    if (request.headers.authorization !== 'Bearer fixture') return response.writeHead(401).end();
    const path = request.url!;
    paths.push(path);
    if (/^\/@gunesis-game%2fdemo$/i.test(path)) return response.writeHead(200, { 'Content-Type': 'application/json' }).end(metadata.replaceAll(origin, local));
    if (path === '/tarballs/' + name + '/' + version + '.tgz') return response.end(archive);
    response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const local = 'http://127.0.0.1:' + address.port;
  const [release] = JSON.parse(await readFile(join(assets, 'catalogue.json'), 'utf8'));
  // Only the test transport changes. Production always uses the fixed HTTPS origin.
  const lock = (await readFile(join(assets, release.lockPath), 'utf8')).replaceAll(origin, local);
  const installer = new PnpmInstaller(new HomeFolder(root), pnpm, async () => 'fixture', async (_, args, cwd, env) => {
    const auth = env.PNPM_CONFIG_NPMRC_AUTH_FILE!;
    await writeFile(auth, (await readFile(auth, 'utf8')).replace('packages.gunesis.net', new URL(local).host));
    const config = join(cwd, '.npmrc');
    await writeFile(config, (await readFile(config, 'utf8')).replace(origin, local));
    await run(cwd, [...args, '--store-dir', join(root, 'store')], env);
  });
  const lockSha256 = createHash('sha256').update(lock).digest('hex');
  const installed = await installer.install({ ...release, lockSha256 }, Buffer.from(lock));
  assert.equal(await readFile(installed.entry, 'utf8'), 'export class Demo {}');
  assert.ok(paths.some(path => /%2f/i.test(path)));
  assert.ok(paths.includes('/tarballs/' + name + '/' + version + '.tgz'));
});
