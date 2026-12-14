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
    const document = await this.document(name);
    const version = wanted ?? document['dist-tags']?.latest;
    const integrity = document.versions?.[version]?.dist?.integrity;
    if (typeof version !== 'string' || typeof integrity !== 'string') throw new Error(`the registry has no version ${wanted ?? '"latest"'} of ${name}`);
    return { name, version, integrity };
  }

  /** What the registry says about every version of a package. */
  async document(name: string): Promise<any> {
    return this.#json(`https://npm.pkg.github.com/${name.replace('/', '%2f')}`);
  }

  /** Takes the address of an archive from the description of its version. */
  async archive(url: string): Promise<Buffer> {
    if (new URL(url).origin !== 'https://npm.pkg.github.com') throw new Error(`${url} is not in the registry`);
    return Buffer.from(await (await this.#get(url)).arrayBuffer());
  }

  async #json(url: string): Promise<any> {
    return (await this.#get(url)).json();
  }

  async #get(url: string): Promise<Response> {
    const response = await this.#fetch(url, { headers: { authorization: `Bearer ${this.#token}` } });
    if (response.ok) return response;
    const hint = response.status === 401 || response.status === 403
      ? '; the token needs read:packages, see "Setup" in README.md'
      : '';
    throw new Error(`GET ${url} returned ${response.status}${hint}`);
  }
}
