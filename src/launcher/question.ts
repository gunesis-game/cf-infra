import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

/** Asks the user something in the terminal. */
export class Question {
  readonly #input: Readable;
  readonly #output: Writable;

  constructor(input: Readable, output: Writable) {
    this.#input = input;
    this.#output = output;
  }

  /** Whether the user agrees. Where nobody can answer, because there is no input, it is a yes. */
  async ask(text: string): Promise<boolean> {
    const lines = createInterface({ input: this.#input });
    this.#output.write(`${text} [y/N] `);
    const answer = await new Promise<string>((resolve) => lines.once('line', resolve).once('close', () => resolve('y')));
    lines.close();
    return /^\s*y(?:es)?\s*$/i.test(answer);
  }
}
