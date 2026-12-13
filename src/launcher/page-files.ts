import { createHash } from 'node:crypto';
import type { AppList } from './app-list.ts';
import type { SignIn } from './sign-in.ts';

/** Downloads from the page what the list says, as the user who is signed in. */
export class PageFiles {
  readonly #page: string;
  readonly #signIn: SignIn;

  constructor(page: string, signIn: SignIn) {
    this.#page = page;
    this.#signIn = signIn;
  }

  async list(): Promise<AppList> {
    return JSON.parse((await this.#get('/apps.json')).toString());
  }

  /** The hash finds damaged downloads. It does not protect against someone who can change the page. */
  async file(path: string, sha256: string): Promise<Buffer> {
    const content = await this.#get(path);
    if (createHash('sha256').update(content).digest('hex') !== sha256) throw new Error(`the download of ${path} is damaged`);
    return content;
  }

  async #get(path: string): Promise<Buffer> {
    const url = new URL(path, this.#page);
    // The token is only for the page.
    if (url.origin !== this.#page) throw new Error(`${path} is not on the page`);
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${await this.#signIn.token()}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5 * 60 * 1000),
    });
    if (!response.ok) throw new Error(`the page answered ${response.status} for ${path}`);
    return Buffer.from(await response.arrayBuffer());
  }
}
