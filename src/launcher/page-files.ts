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
    const url = new URL('/apps.json', this.#page);
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${await this.#signIn.token()}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5 * 60 * 1000),
    });
    if (!response.ok) throw new Error(`the page answered ${response.status} for /apps.json`);
    return response.json();
  }
}
