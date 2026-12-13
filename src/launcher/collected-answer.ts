import { Writable } from 'node:stream';
import type { AnswerTarget } from './answer-target.ts';
import type { StateAnswer } from './state-answer.ts';

/** Keeps the whole answer of the store, because the relay takes it in one message. */
export class CollectedAnswer extends Writable implements AnswerTarget {
  headersSent = false;
  readonly #limit: number;
  readonly #parts: Uint8Array[] = [];
  readonly #headers: [string, string][] = [];
  #status = 503;
  #size = 0;

  constructor(limit: number) {
    super();
    this.#limit = limit;
    // The answer is then not complete, which is all that matters.
    this.on('error', () => {});
  }

  writeHead(status: number, headers: Record<string, string> | string[] = []): this {
    this.headersSent = true;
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

  /** Undefined if the store stopped before its answer was complete. 502 is the launcher's own status for that. */
  answer(): StateAnswer | undefined {
    if (!this.writableFinished || this.#status === 502) return undefined;
    return { status: this.#status, headers: this.#headers, body: Buffer.concat(this.#parts) };
  }
}
