import { randomBytes } from 'node:crypto';
import type { HomeFolder } from './home-folder.ts';
import type { RelayConnection } from './relay-connection.ts';
import type { SignIn } from './sign-in.ts';

/**
 * Connects Google Drive right after the sign-in, in the same browser tab. The relay makes the address at Google and
 * exchanges the code, because only it has the client secret. This computer only keeps the sealed copy that the relay
 * gives back, which is of no use without the relay (docs/drive-channel.md).
 */
export class DriveConsent {
  readonly #home: HomeFolder;
  readonly #relay: RelayConnection;
  readonly #signIn: SignIn;
  readonly #file = 'drive.json';
  readonly #google = 'https://accounts.google.com/';
  #kept: { user: string; sealed: string } | undefined;
  #started: string | undefined;

  constructor(home: HomeFolder, relay: RelayConnection, signIn: SignIn) {
    this.#home = home;
    this.#relay = relay;
    this.#signIn = signIn;
    const kept = home.read(this.#file);
    this.#kept = kept === undefined ? undefined : JSON.parse(kept);
  }

  /** The sealed copy for a connection of this user. Undefined if Drive was not connected for that user. */
  copy(user: string): string | undefined {
    return this.#kept?.user === user ? this.#kept.sealed : undefined;
  }

  /** Returns the address at Google where the user agrees. */
  async start(): Promise<string> {
    const state = randomBytes(32).toString('base64url');
    this.#started = state;
    const { address } = JSON.parse(await this.#ask({ start: { state } }));
    if (typeof address !== 'string' || !address.startsWith(this.#google)) throw new Error('the relay gave no address at Google');
    return address;
  }

  /** Takes what the browser brought back from Google. If the user said no there, Drive stays as it was, and the apps work without it. */
  async finish(answer: URLSearchParams): Promise<void> {
    if (this.#started === undefined || answer.get('state') !== this.#started) throw new Error('this was not started here, or is an old one');
    this.#started = undefined;
    const code = answer.get('code');
    if (!code) return;
    const identity = await this.#signIn.identity();
    if (identity === undefined) throw new Error('nobody is signed in');
    const sealed = await this.#ask({ connect: { code } });
    this.#kept = { user: identity.user, sealed };
    this.#home.write(this.#file, JSON.stringify(this.#kept));
  }

  async #ask(line: object): Promise<string> {
    const answer = await this.#relay.send('drive', 'cf-infra', JSON.stringify(line));
    const text = new TextDecoder().decode(answer?.body);
    if (answer?.status !== 200) throw new Error(`the relay did not connect Google Drive: ${answer?.status ?? 'no answer'} ${text}`);
    return text;
  }
}
