/** How large the parts of a file are on their way to the relay and back, by how long each takes, because an answer only has 10 seconds. */
export class PartSize {
  readonly #limits = { least: 256 * 1024, most: 4 * 1024 * 1024 };
  /** In milliseconds. */
  readonly #quick = 2000;
  readonly #slow = 4000;
  #bytes = 512 * 1024;

  get bytes(): number {
    return this.#bytes;
  }

  /** The next part is larger or smaller, depending on this one. */
  took(milliseconds: number): void {
    if (milliseconds < this.#quick) this.#bytes = Math.min(this.#bytes * 2, this.#limits.most);
    else if (milliseconds > this.#slow) this.#bytes = Math.max(this.#bytes / 2, this.#limits.least);
  }
}
