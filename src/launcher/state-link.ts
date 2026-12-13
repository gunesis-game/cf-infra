import type { RelayLink } from './relay-link.ts';
import type { RelayRenewal } from './relay-renewal.ts';
import type { StateAnswer } from './state-answer.ts';

/** One connection to the relay, with the requests of the apps that wait for an answer on it. */
export class StateLink {
  /** Who the connection belongs to. */
  readonly user: string;
  readonly #link: RelayLink;
  readonly #waiting = new Map<number, (answer: StateAnswer | undefined) => void>();
  #ending = false;
  /** How many messages came. */
  #heard = 0;

  constructor(user: string, link: RelayLink) {
    this.user = user;
    this.#link = link;
  }

  get open(): boolean {
    return this.#link.open;
  }

  /** Whether the connection can be used for a new request. */
  usable(renewal: RelayRenewal): boolean {
    return !this.#ending && this.open && !renewal.due(this.#link);
  }

  send(message: string | Uint8Array<ArrayBuffer>): void {
    this.#link.send(message);
  }

  /** Returns undefined if the connection ended first, or no answer came in time. */
  ask(id: number, frame: Uint8Array<ArrayBuffer>, timeLimit: number): Promise<StateAnswer | undefined> {
    return new Promise((resolve) => {
      const before = this.#heard;
      const late = setTimeout(() => {
        // The connection can be dead without anyone knowing. If anything else came, only the answer is late.
        if (this.#heard === before) this.#ending = true;
        this.settle(id, undefined);
      }, timeLimit);
      this.#waiting.set(id, (answer) => {
        clearTimeout(late);
        resolve(answer);
      });
      this.send(frame);
    });
  }

  /** Something came on this connection, so it works. */
  hear(): void {
    this.#heard++;
  }

  settle(id: number, answer: StateAnswer | undefined): void {
    const settle = this.#waiting.get(id);
    this.#waiting.delete(id);
    settle?.(answer);
    if (this.#ending) this.end();
  }

  /** Closes the connection after the last answer. */
  end(): void {
    this.#ending = true;
    if (this.#waiting.size === 0) this.#link.close();
  }

  /** Closes the connection now, or takes that it is closed. No more answers come. */
  close(): void {
    this.end();
    for (const id of [...this.#waiting.keys()]) this.settle(id, undefined);
  }
}
