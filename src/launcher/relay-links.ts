import { RelayLink } from './relay-link.ts';
import type { SignIn } from './sign-in.ts';

/** Opens connections to the relay, as the user who is signed in. */
export class RelayLinks {
  readonly #address: string;
  readonly #signIn: SignIn;

  /** Takes the origin of the page. */
  constructor(page: string, signIn: SignIn) {
    this.#address = page.replace(/^http/, 'ws');
    this.#signIn = signIn;
  }

  /** Who the connections belong to, or undefined if nobody is signed in. */
  async user(): Promise<string | undefined> {
    return (await this.#signIn.identity())?.user;
  }

  async open(
    path: '/relay' | '/relay/host',
    receive: (message: unknown, link: RelayLink) => void,
    closed: (code: number, link: RelayLink) => void,
  ): Promise<RelayLink> {
    const link = new RelayLink(`${this.#address}${path}`, await this.#signIn.token(), receive, closed);
    await link.opened;
    return link;
  }
}
