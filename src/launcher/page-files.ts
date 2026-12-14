import type { AppList } from './app-list.ts';
import type { SignIn } from './sign-in.ts';

/** Downloads the list of apps from the page, as the user who is signed in. */
export class PageFiles {
  readonly #page: string;
  readonly #signIn: SignIn;

  constructor(page: string, signIn: SignIn) {
    this.#page = page;
    this.#signIn = signIn;
  }

  async list(): Promise<AppList> {
    const response = await fetch(new URL('/apps.json', this.#page), {
      headers: { authorization: `Bearer ${await this.#signIn.token()}` },
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`the page answered ${response.status} for the list of apps`);
    return response.json();
  }
}
