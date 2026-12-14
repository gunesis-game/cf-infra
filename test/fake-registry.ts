import { createHash } from 'node:crypto';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { Pnpm } from '../src/pnpm.ts';
import type { Registry } from '../src/registry.ts';

/** GitHub Packages in memory. pnpm packs what is published. */
export class FakeRegistry implements Pick<Registry, 'document' | 'archive'> {
  readonly #versions = new Map<string, Map<string, { manifest: Record<string, any>; content: Buffer }>>();

  /** Takes the folder of a package. */
  async publish(folder: string): Promise<void> {
    const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    await new Pnpm().run(folder, 'pack', '--out', 'package.tgz');
    renameSync(join(folder, 'package.tgz'), `${folder}.tgz`);
    const versions = this.#versions.get(manifest.name) ?? new Map();
    this.#versions.set(manifest.name, versions.set(manifest.version, { manifest, content: readFileSync(`${folder}.tgz`) }));
  }

  async document(name: string): Promise<any> {
    const versions = [...this.#versions.get(name) ?? []];
    if (versions.length === 0) throw new Error(`there is no ${name}`);
    return {
      name,
      'dist-tags': { latest: versions.at(-1)![0] },
      versions: Object.fromEntries(versions.map(([version, { manifest, content }]) => [version, {
        ...manifest, dist: { tarball: `${name}@${version}`, integrity: `sha512-${createHash('sha512').update(content).digest('base64')}` },
      }])),
    };
  }

  async archive(address: string): Promise<Buffer> {
    const at = address.lastIndexOf('@');
    return this.#versions.get(address.slice(0, at))!.get(address.slice(at + 1))!.content;
  }
}
