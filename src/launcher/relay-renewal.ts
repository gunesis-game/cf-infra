import type { RelayLink } from './relay-link.ts';

/** Says when the connection to the relay has to be renewed, and how long to wait after an attempt that failed. */
export class RelayRenewal {
  /** The relay closes a connection after an hour, so that Access checks the user again. */
  readonly #ageLimit = 50 * 60 * 1000;
  readonly #first = 1000;
  readonly #longest = 5 * 60 * 1000;
  #pause = this.#first;

  due(link: RelayLink): boolean {
    return Date.now() - link.since >= this.#ageLimit;
  }

  /** The pause before the next attempt. Doubles each time, because every attempt can cost a request. */
  pause(): number {
    const pause = this.#pause;
    this.#pause = Math.min(pause * 2, this.#longest);
    return pause;
  }

  /** The connection works, so the pauses start from the beginning. */
  reset(): void {
    this.#pause = this.#first;
  }
}
