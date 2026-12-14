import { createHash } from 'node:crypto';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';

/** Builds a binary-safe assets upload plan without credentials or Cloudflare writes. */
export class RegistryAssetPlan {
  readonly #assets = new Map<string, { bytes: Buffer; type: string }>();
  readonly #manifest: Record<string, { hash: string; size: number }> = Object.create(null);
  #total = 0;

  async read(directory: string): Promise<void> {
    if (Object.keys(this.#manifest).length) throw new Error('Registry plan already populated');
    if (!(await lstat(directory)).isDirectory()) throw new Error('Expected snapshot directory');
    await this.#walk(directory, '');
    if (!this.#manifest['/catalogue.json']) throw new Error('Missing registry catalogue');
  }

  get manifest(): Readonly<Record<string, { hash: string; size: number }>> {
    return structuredClone(this.#manifest);
  }

  get digest(): string {
    return createHash('sha256').update(JSON.stringify(this.#manifest)).digest('hex');
  }

  get bytes(): number { return this.#total; }

  /** Only materializes the content hashes Cloudflare requests, never the whole snapshot again. */
  bucket(hashes: readonly string[]): FormData {
    const form = new FormData();
    const seen = new Set<string>();
    for (const hash of hashes) {
      const asset = this.#assets.get(hash);
      if (!asset || seen.has(hash)) throw new Error('Unexpected or repeated upload hash');
      seen.add(hash);
      form.append(hash, new Blob([asset.bytes.toString('base64')], { type: asset.type }), hash);
    }
    return form;
  }

  async #walk(directory: string, prefix: string): Promise<void> {
    for (const name of (await readdir(directory)).sort()) {
      if (!/^[A-Za-z0-9_@.+-]+$/.test(name) || name === '.' || name === '..') throw new Error('Unsafe registry asset name');
      const file = join(directory, name);
      const path = prefix + '/' + name;
      const info = await lstat(file);
      if (info.isDirectory()) {
        if (path.split('/').length > 10) throw new Error('Registry asset nesting exceeds ceiling');
        await this.#walk(file, path);
        continue;
      }
      if (!info.isFile()) throw new Error('Registry assets must be regular files');
      if (path === '/_headers') continue;
      if (Object.keys(this.#manifest).length >= 2000 || info.size > 5 * 1024 * 1024 || this.#total + info.size > 100 * 1024 * 1024) throw new Error('Registry asset ceiling exceeded');
      const bytes = await readFile(file);
      if (bytes.length !== info.size) throw new Error('Registry asset changed while reading');
      const type = path.endsWith('.tgz') ? 'application/octet-stream' : path.endsWith('.yaml') ? 'application/yaml' : 'application/json';
      const hash = createHash('sha256').update(type + '\n').update(bytes).digest('hex').slice(0, 32);
      this.#assets.set(hash, { bytes, type });
      this.#manifest[path] = { hash, size: bytes.length };
      this.#total += bytes.length;
    }
  }
}
