import { createHash } from 'node:crypto';
import { PortableLockfile } from './portable-lockfile.ts';
import type { Release } from './release.ts';

/** Historical lockfiles are explicitly approved with their original dependency closure.
 * Only metadata is retained in Git; no archive bytes or authentication material.
 */
export class RetainedLockfiles {
  readonly #entries: { sha256: string; source: string }[];
  constructor(input: unknown) {
    if (!Array.isArray(input) || input.length > 100) throw new Error('Invalid historical lockfile policy');
    const hashes = new Set<string>();
    let total = 0;
    this.#entries = input.map(item => {
      if (!item || typeof item !== 'object' || typeof item.sha256 !== 'string' ||
          !/^[a-f0-9]{64}$/.test(item.sha256) || typeof item.source !== 'string' ||
          Buffer.byteLength(item.source) > 1024 * 1024 ||
          (total += Buffer.byteLength(item.source)) > 10 * 1024 * 1024 ||
          hashes.has(item.sha256)) throw new Error('Invalid historical lockfile');
      hashes.add(item.sha256);
      return { sha256: item.sha256, source: item.source };
    });
  }

  files(approved: readonly Release[]): Map<string, Buffer> {
    const files = new Map<string, Buffer>();
    for (const { sha256, source } of this.#entries) {
      const bytes = Buffer.from(new PortableLockfile().convert(source, approved));
      if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Retained lockfile digest mismatch');
      files.set('locks/' + sha256 + '.yaml', bytes);
    }
    return files;
  }
}
