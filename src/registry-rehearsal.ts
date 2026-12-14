import { ProductionGraph } from './production-graph.ts';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HomeFolder } from './launcher/home-folder.ts';
import { PnpmInstaller } from './launcher/pnpm-installer.ts';
import type { RegistryRelease } from './launcher/registry-release.ts';
import type { RegistryAssetPlan } from './registry-asset-plan.ts';

/** Replay the verified plan with an ephemeral loopback registry. No GitHub credentials enter pnpm. */
export class RegistryRehearsal {
  readonly #origin = 'https://packages.gunesis.net';

  async run(plan: RegistryAssetPlan, directory: string, releases: readonly RegistryRelease[], graphs?: ReadonlyMap<string, unknown>) {
    const program = process.env.npm_execpath;
    if (!program || !releases.length) throw new Error('Run registry verification through pnpm with approved apps');
    const token = randomBytes(32).toString('hex');
    const metadata = new Set<string>();
    const archives = new Set<string>();
    let local: string;
    const server = createServer((request, response) => {
      if (request.method !== 'GET' || request.headers.authorization !== 'Bearer ' + token) {
        response.writeHead(401).end();
        return;
      }
      const path = (request.url ?? '').replace(/^\/@gunesis-game%2f/i, '/@gunesis-game/');
      const archive = path.startsWith('/tarballs/@gunesis-game/');
      const data = archive || path.startsWith('/@gunesis-game/') ? plan.bytesAt(path) : undefined;
      if (!data) {
        response.writeHead(404).end();
        return;
      }
      if (archive) {
        archives.add(path);
        response.end(data);
      } else {
        if (/%2f/i.test(request.url!)) metadata.add(path);
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(data.toString().replaceAll(this.#origin, local));
      }
    });
    server.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No loopback registry port');
      local = 'http://127.0.0.1:' + address.port;
      const observed = new ProductionGraph();
      let actual: string[] = [];
      const installer = new PnpmInstaller(new HomeFolder(directory), program, async () => token, async (_, args, cwd, env) => {
        const auth = env.PNPM_CONFIG_NPMRC_AUTH_FILE!;
        const config = join(cwd, '.npmrc');
        await writeFile(auth, (await readFile(auth, 'utf8')).replace('packages.gunesis.net', new URL(local).host));
        await writeFile(config, (await readFile(config, 'utf8')).replace(this.#origin, local));
        const js = /\.(?:c?js|mjs)$/i.test(program);
        await promisify(execFile)(js ? process.execPath : program, js ? [program, ...args] : args,
          { cwd, env, windowsHide: true, timeout: 300_000 });
        const list = ['list', '--prod', '--depth', 'Infinity', '--json'];
        const { stdout } = await promisify(execFile)(js ? process.execPath : program, js ? [program, ...list] : list,
          { cwd, env, windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
        actual = observed.edges(JSON.parse(stdout));
      });
      for (const release of releases) {
        const bytes = plan.bytesAt(release.lockPath);
        if (!bytes || createHash('sha256').update(bytes).digest('hex') !== release.lockSha256) throw new Error('Unexpected rehearsal lockfile');
        const lock = Buffer.from(bytes.toString().replaceAll(this.#origin, local));
        const lockSha256 = createHash('sha256').update(lock).digest('hex');
        await installer.install({ ...release, lockSha256 }, lock);
        if (graphs && JSON.stringify(actual) !== JSON.stringify(observed.edges(graphs.get(release.name)))) {
          throw new Error('Frozen dependency graph differs from the checked installation');
        }
        if (!metadata.has('/' + release.name) || !archives.has('/tarballs/' + release.name + '/' + release.version + '.tgz')) {
          throw new Error('Missing authenticated root metadata or tarball read');
        }
      }
      return { apps: releases.length, metadata: metadata.size, archives: archives.size };
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }
}
