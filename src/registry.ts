import type { Release } from './release.ts';

/** Reads the organisation's npm packages from GitHub Packages. */
export class Registry {
  readonly #owner: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #pageSize = 100;

  constructor(owner: string, token: string, fetcher: typeof fetch) {
    this.#owner = owner.toLowerCase();
    this.#token = token;
    this.#fetch = fetcher;
  }

  /** The names, with scope, of every npm package in the organisation that the token can read. */
  async packages(): Promise<string[]> {
    const names: string[] = [];
    for (let page = 1; ; page++) {
      const url = `https://api.github.com/orgs/${this.#owner}/packages?package_type=npm&per_page=${this.#pageSize}&page=${page}`;
      const found = await this.#json(url) as { name: string }[];
      // GitHub gives the name without the scope, which is always the owner.
      names.push(...found.map(({ name }) => name.startsWith('@') ? name : `@${this.#owner}/${name}`));
      if (found.length < this.#pageSize) return names.sort();
    }
  }

  /** The version that the registry calls "latest", or the given one. */
  async release(name: string, wanted?: string): Promise<Release> {
    const document = await this.#json(`https://npm.pkg.github.com/${name.replace('/', '%2f')}`);
    const version = wanted ?? document['dist-tags']?.latest;
    const integrity = document.versions?.[version]?.dist?.integrity;
    if (typeof version !== 'string' || typeof integrity !== 'string') throw new Error(`the registry has no version ${wanted ?? '"latest"'} of ${name}`);
    return { name, version, integrity };
  }

  async #json(url: string): Promise<any> {
    const response = await this.#fetch(url, { headers: { authorization: `Bearer ${this.#token}`, accept: 'application/json' } });
    if (response.ok) return response.json();
    const hint = response.status === 401 || response.status === 403
      ? '; the token needs read:packages, see "Setup" in README.md'
      : '';
    throw new Error(`GET ${url} returned ${response.status}${hint}`);
  }
}
