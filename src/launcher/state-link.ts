import type { AnswerHead } from '../relay/answer-head.ts';
import { RelayFrames } from '../relay/relay-frames.ts';
import type { RelayLink } from './relay-link.ts';
import type { StateAnswer } from './state-answer.ts';

/** The requests of the apps that wait for an answer on one connection. */
export class StateLink {
  /** Who the connection belongs to. */
  readonly user: string;
  readonly #frames = new RelayFrames();
  readonly #waiting = new Map<number, (answer: StateAnswer | undefined) => void>();
  #link: RelayLink | undefined;
  #ending = false;

  constructor(user: string) {
    this.user = user;
  }

  /** Takes the connection once it is open. */
  use(link: RelayLink): void {
    this.#link = link;
  }

  /** Whether the connection can be used for a new request. */
  usable(ageLimit: number): boolean {
    return !this.#ending && this.#link !== undefined && this.#link.open && Date.now() - this.#link.since < ageLimit;
  }

  /** Returns undefined if the connection ended first, or no answer came in time. */
  ask(id: number, frame: Uint8Array<ArrayBuffer>, timeLimit: number): Promise<StateAnswer | undefined> {
    return new Promise((resolve) => {
      const late = setTimeout(() => {
        // The connection can be dead without anyone knowing.
        this.#ending = true;
        this.#settle(id, undefined);
      }, timeLimit);
      this.#waiting.set(id, (answer) => {
        clearTimeout(late);
        resolve(answer);
      });
      this.#link!.send(frame);
    });
  }

  /** Closes the connection after the last answer. */
  end(): void {
    this.#ending = true;
    if (this.#waiting.size === 0) this.#link?.close();
  }

  receive(message: unknown): void {
    const frame = this.#frames.decode(message);
    if (frame === undefined) return;
    const { id, status, headers } = frame.head as unknown as AnswerHead;
    this.#settle(id, { status, headers, body: frame.body });
  }

  /** The connection ended, so no more answers come. */
  drop(): void {
    for (const id of [...this.#waiting.keys()]) this.#settle(id, undefined);
  }

  #settle(id: number, answer: StateAnswer | undefined): void {
    const settle = this.#waiting.get(id);
    this.#waiting.delete(id);
    settle?.(answer);
    if (this.#ending) this.end();
  }
}
