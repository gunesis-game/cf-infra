/** The contract's rules for the files of the user. The app's process and the launcher both check them. */
export class UserFileRules {
  /** As UTF-8. */
  readonly #sizeLimit = 10_000_000;
  readonly #name = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+)?$/;

  /** Throws an error, without a reason, if it is not a name of the contract. */
  name(name: unknown): string {
    if (typeof name !== 'string' || name.length > 32 || !this.#name.test(name)) {
      throw new TypeError(`"${String(name).slice(0, 40)}" is not a name of a file: at most 32 lowercase letters, digits and single hyphens, with at most one extension`);
    }
    return name;
  }

  /** Throws an error, without a reason, if it is not text of the contract. */
  text(text: unknown): string {
    if (typeof text !== 'string' || !text.isWellFormed()) throw new TypeError('a file is text, without lone surrogates');
    if (Buffer.byteLength(text) > this.#sizeLimit) throw new RangeError('a file has at most 10 000 000 bytes as UTF-8');
    return text;
  }
}
