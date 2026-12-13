import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** A log on the user's computer. Keeps one older file, so it cannot fill the disk. */
export class LogFile {
  readonly #file: string;
  readonly #limit: number;
  #size: number;

  constructor(file: string, limit = 5 * 1024 * 1024) {
    mkdirSync(dirname(file), { recursive: true });
    this.#file = file;
    this.#limit = limit;
    this.#size = existsSync(file) ? statSync(file).size : 0;
  }

  line(text: string): void {
    this.write(`${new Date().toISOString()} ${text}\n`);
  }

  /** Never throws, because a full disk must not stop the apps. */
  write(text: string | Buffer): void {
    try {
      if (this.#size >= this.#limit) {
        renameSync(this.#file, `${this.#file}.old`);
        this.#size = 0;
      }
      writeFileSync(this.#file, text, { flag: 'a' });
      this.#size += Buffer.byteLength(text);
    } catch {
      // There is nowhere else to report it.
    }
  }
}
