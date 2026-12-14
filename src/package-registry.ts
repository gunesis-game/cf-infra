import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PackedLauncher } from './packed-launcher.ts';
import type { Registry } from './registry.ts';

/**
 * The packages of the organisation as static files, in the layout that pnpm expects of a registry: for each package a
 * description, and an archive for each version. The launcher is one of them.
 */
export class PackageRegistry {
  readonly #registry: Registry;
  readonly #launcher: PackedLauncher;
  /** Half of the 25 MiB that Cloudflare accepts for a static file. */
  readonly #sizeLimit = 12.5 * 1024 * 1024;
  /** What pnpm reads of a version. */
  readonly #fields = ['name', 'version', 'dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta', 'bin', 'engines', 'os', 'cpu', 'libc'];

  constructor(registry: Registry, launcher: PackedLauncher) {
    this.#registry = registry;
    this.#launcher = launcher;
  }

  /** Serves every version of every package on this computer while `use` runs, for pnpm to choose from. */
  async serve<Result>(use: (origin: string) => Promise<Result>): Promise<Result> {
    const server = createServer((request, response) => {
      const name = decodeURIComponent(request.url!.slice('/npm/'.length));
      this.#document(name).then(
        (document) => response.end(JSON.stringify(this.#describe(origin, document, Object.keys(document.versions)))),
        () => response.writeHead(404).end(),
      );
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      return await use(origin);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }

  /** The files for these versions, by their path on the page. Takes the versions of each package. */
  async files(origin: string, chosen: ReadonlyMap<string, string[]>): Promise<Map<string, string | Buffer>> {
    const files = new Map<string, string | Buffer>();
    for (const [name, versions] of chosen) {
      const document = await this.#document(name);
      files.set(`/npm/${name}`, JSON.stringify(this.#describe(origin, document, versions)));
      for (const version of versions) {
        const { tarball, integrity } = document.versions[version].dist;
        const content = name === this.#launcher.name ? this.#launcher.content : await this.#registry.archive(tarball);
        if (this.#integrity(content) !== integrity) throw new Error(`the download of ${name}@${version} is damaged`);
        if (content.length > this.#sizeLimit) throw new Error(`${name}@${version} is ${content.length} bytes, over the limit of ${this.#sizeLimit}`);
        files.set(this.#archive(name, version), content);
      }
    }
    return files;
  }

  async #document(name: string): Promise<any> {
    const { name: own, version, content } = this.#launcher;
    if (name !== own) return this.#registry.document(name);
    return { name, versions: { [version]: { name, version, dist: { integrity: this.#integrity(content) } } } };
  }

  #describe(origin: string, document: any, versions: string[]): object {
    const described = versions.map((version) => {
      const { dist, ...manifest } = document.versions[version];
      const fields = Object.entries(manifest).filter(([field]) => this.#fields.includes(field));
      return [version, { ...Object.fromEntries(fields), dist: { tarball: `${origin}${this.#archive(document.name, version)}`, integrity: dist.integrity } }];
    });
    const latest = document['dist-tags']?.latest;
    return { name: document.name, 'dist-tags': { latest: versions.includes(latest) ? latest : versions.at(-1) }, versions: Object.fromEntries(described) };
  }

  /** The usual address of an archive. pnpm leaves that out of a lockfile, so the same lockfile works for every origin. */
  #archive(name: string, version: string): string {
    return `/npm/${name}/-/${name.slice(name.indexOf('/') + 1)}-${version}.tgz`;
  }

  #integrity(content: Buffer): string {
    return `sha512-${createHash('sha512').update(content).digest('base64')}`;
  }
}
