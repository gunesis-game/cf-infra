import type { HostQuestion } from '../relay/host-question.ts';
import type { StateQuestion } from '../relay/state-question.ts';
import type { ComputerKey } from './computer-key.ts';
import type { LogFile } from './log-file.ts';
import type { RelayAnswerer } from './relay-answerer.ts';
import { RelayConnection } from './relay-connection.ts';
import type { SignIn } from './sign-in.ts';
import type { StateAnswer } from './state-answer.ts';

/**
 * Connects this computer to the relay, with one connection for everything. The requests of all apps here go out over it,
 * and while this computer is the host, the requests from other computers come in over it.
 *
 * Whatever needs the connection calls `#open()`, which replaces it if it is not good any more. Only the host needs it
 * all the time, and calls that every minute.
 */
export class RelayClient {
  readonly #socket: (token: string) => WebSocket;
  readonly #signIn: SignIn;
  readonly #key: ComputerKey;
  readonly #log: LogFile;
  readonly #sizeLimit = 1024 * 1024;
  /** For all apps together. Keeps an app that asks without end from using up what Cloudflare includes. */
  readonly #hourLimit = 2000;
  readonly #beat = 60_000;
  readonly #pauses = { first: 1000, longest: 5 * 60 * 1000 };
  #hour = { start: -Infinity, count: 0 };
  #connection: RelayConnection | undefined;
  #opening: Promise<void> | undefined;
  /** No attempt to connect comes before `next`. Every attempt can cost a request, so the pause doubles if they come soon after each other. */
  #attempt = { next: -Infinity, pause: 0 };
  /** Present while this computer is the host. */
  #host: { readonly answer: RelayAnswerer } | undefined;
  /** Another computer became the host. Only a new start of the launcher tries again, so that the two do not take turns. */
  #replaced = false;

  /** Takes what opens a WebSocket to the relay with a token of the user. */
  constructor(socket: (token: string) => WebSocket, signIn: SignIn, key: ComputerKey, log: LogFile) {
    this.#socket = socket;
    this.#signIn = signIn;
    this.#key = key;
    this.#log = log;
  }

  /** Sends a request of an app here. Never throws an error. The contract says that the status is 503 if the data cannot be reached. */
  async ask(question: Omit<StateQuestion, 'id'>, body: Uint8Array): Promise<StateAnswer> {
    if (body.length > this.#sizeLimit) return this.#refuse(413, 'This is too large.');
    try {
      this.#count();
      const answer = await (await this.#open()).ask(question, body);
      if (answer.status !== 503) return answer;
      this.#log.line(`${question.app} cannot reach its data: the host is not there now`);
    } catch (error) {
      this.#log.line(`${question.app} cannot reach its data: ${(error as Error).message}`);
    }
    return this.#refuse(503, 'The data cannot be reached now.');
  }

  /** Makes this computer the host, with what answers the requests that come in. Without that, it is not the host any more. */
  serve(answer: RelayAnswerer | undefined): void {
    if (this.#replaced || answer === this.#host?.answer) return;
    this.#host = answer && { answer };
    this.#connection?.finish();
    this.#connection = undefined;
    if (this.#host !== undefined) void this.#stay(this.#host);
  }

  /** Before the launcher ends. The relay may not notice otherwise, and then others wait for a host that is gone. */
  close(): void {
    this.#connection?.close();
  }

  /** Stays connected as long as this computer is the host. */
  async #stay(host: { readonly answer: RelayAnswerer }): Promise<void> {
    while (this.#host === host) {
      try {
        const connection = await this.#open();
        if (connection.replaced) {
          this.#log.line('another computer became the host');
          this.serve(undefined);
          this.#replaced = true;
          return;
        }
        connection.ping();
        await Promise.race([connection.closed, this.#wait(this.#beat)]);
      } catch (error) {
        this.#log.line(`the host is not connected: ${(error as Error).message}`);
        const left = this.#attempt.next - Date.now();
        // Without an attempt, for example because nobody is signed in, there is nothing to wait for.
        await this.#wait(left > 0 ? left : this.#beat);
      }
    }
  }

  /** Returns a connection for the user and the role that this computer has now. */
  async #open(): Promise<RelayConnection> {
    while (true) {
      const identity = await this.#signIn.identity();
      if (identity === undefined) throw new Error('nobody is signed in');
      const connection = this.#connection;
      const forHost = connection?.accepted !== undefined;
      if (connection?.usable && connection.user === identity.user && forHost === (this.#host !== undefined)) return connection;
      // Once for all that need it.
      this.#opening ??= this.#connect().finally(() => this.#opening = undefined);
      await this.#opening;
    }
  }

  /** Replaces the connection. The earlier one is used until the new one is ready, and then finishes what it has. */
  async #connect(): Promise<void> {
    const { next, pause } = this.#attempt;
    const { first, longest } = this.#pauses;
    const now = Date.now();
    if (now < next) throw new Error('the last attempt to connect was a moment ago');
    const following = now - next > longest ? first : Math.min(pause * 2, longest);
    this.#attempt = { next: now + following, pause: following };
    const host = this.#host;
    const token = await this.#signIn.token();
    // The relay takes the user from the token.
    const { user } = (await this.#signIn.identity())!;
    const connection = new RelayConnection(this.#socket(token), user, host && ((nonce) => this.#key.prove(nonce)), (question, body) => void this.#pass(host!.answer, question, body));
    await connection.ready;
    // This computer became the host in the meantime, or is not any more.
    if (host !== this.#host) return connection.finish();
    if (host !== undefined) this.#log.line(connection.accepted ? 'the host is connected' : 'the relay does not recognise this computer as the host');
    this.#connection?.finish();
    this.#connection = connection;
  }

  async #pass(answer: RelayAnswerer, question: HostQuestion, body: Uint8Array): Promise<void> {
    const given = await answer(question, body).catch((error: Error) => {
      this.#log.line(`a request from the relay got no answer: ${error.message}`);
      return this.#refuse(503, 'The data cannot be reached now.');
    });
    // Not always the connection that the request came from. The relay only takes answers from the newest.
    this.#connection?.answer(question, given);
  }

  #count(): void {
    if (Date.now() - this.#hour.start >= 60 * 60 * 1000) this.#hour = { start: Date.now(), count: 0 };
    if (++this.#hour.count > this.#hourLimit) throw new Error(`the apps asked more than ${this.#hourLimit} times in an hour`);
  }

  #wait(time: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, time));
  }

  #refuse(status: number, text: string): StateAnswer {
    return { status, headers: [['content-type', 'text/plain']], body: new TextEncoder().encode(text) };
  }
}
