import { Writable } from 'node:stream';
import type { AnswerTarget } from './answer-target.ts';
import type { MessageAnswer } from '../relay/message-answer.ts';

/** Keeps the whole answer of an app, because the relay takes it in one message. */
export class CollectedAnswer extends Writable implements AnswerTarget {
  /** From the beginning, so that the launcher ends this if the app stops, instead of making up an answer. */
  readonly headersSent = true;
  readonly #limit: number;
  readonly #parts: Uint8Array[] = [];
  readonly #headers: [string, string][] = [];
  #status = 0;
  #size = 0;

  constructor(limit: number) {
    super();
    this.#limit = limit;
    // The answer is then not complete, which is all that matters.
    this.on('error', () => {});
  }

  writeHead(status: number, headers: Record<string, string> | string[] = []): this {
    this.#status = status;
    const list = Array.isArray(headers) ? headers : Object.entries(headers).flat();
    for (let index = 0; index < list.length; index += 2) this.#headers.push([list[index], list[index + 1]]);
    return this;
  }

  flushHeaders(): void {}

  override _write(part: Uint8Array, _encoding: string, done: (error?: Error) => void): void {
    this.#size += part.length;
    if (this.#size > this.#limit) return done(new Error('the answer is too large'));
    this.#parts.push(part);
    done();
  }

  /** Throws an error if the app stopped or failed before its answer was complete. */
  answer(): MessageAnswer {
    if (!this.writableFinished) throw new Error('its answer is not complete, or too large');
    return { status: this.#status, headers: this.#headers, body: Buffer.concat(this.#parts) };
  }
}
