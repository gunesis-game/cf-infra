import type { Release } from './release.ts';

/** Explicit historical approvals, not an automatic mirror of all upstream versions. */
export class RetainedReleases {
  readonly #releases: Release[];
  constructor(input: unknown) {
    if (!Array.isArray(input) || input.length > 250) throw new Error('Invalid retained release policy');
    const seen = new Set<string>();
    this.#releases = input.map(item => {
      if (!item || typeof item !== 'object' || typeof item.name !== 'string' ||
          !/^@gunesis-game\/[a-z0-9][a-z0-9._-]*$/.test(item.name) ||
          item.name === '@gunesis-game/cf-infra-launcher' ||
          typeof item.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(item.version) ||
          typeof item.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity)) throw new Error('Invalid retained release');
      const key = item.name + '@' + item.version;
      if (seen.has(key)) throw new Error('Duplicate retained release');
      seen.add(key);
      return { name: item.name, version: item.version, integrity: item.integrity };
    });
  }

  merge(current: readonly Release[]): Release[] {
    const versions = new Map(current.map(release => [release.name + '@' + release.version, release]));
    for (const release of this.#releases) {
      const key = release.name + '@' + release.version;
      const existing = versions.get(key);
      if (existing && existing.integrity !== release.integrity) throw new Error('Retained release integrity changed: ' + key);
      if (!existing) versions.set(key, release);
    }
    return [...versions.values()].sort((a,b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  }
}
