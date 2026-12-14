import type { AnswerHead } from './answer-head.ts';
import type { MessageAnswer } from './message-answer.ts';

/** Waits for the answer to one message, with what the relay says about it. The first answer wins. */
export class FirstAnswer {
  readonly #result = Promise.withResolvers<MessageAnswer | undefined>();
  /** How many computers can still give one. The relay says how many got the message before any of them can answer. */
  #left = 0;

  /** Undefined if nobody is subscribed to the channel. Fails if no answer came. */
  get promise(): Promise<MessageAnswer | undefined> {
    return this.#result.promise;
  }

  receive(head: Record<string, unknown>, body: Uint8Array): void {
    const { answer } = head as unknown as AnswerHead;
    if (answer) return this.#result.resolve({ ...answer, body });
    this.#left = answer === null ? this.#left - 1 : head.subscribers as number;
    if (this.#left > 0) return;
    if (answer === null) this.fail(new Error('every subscriber failed or stopped'));
    else this.#result.resolve(undefined);
  }

  fail(error: Error): void {
    this.#result.reject(error);
  }
}
