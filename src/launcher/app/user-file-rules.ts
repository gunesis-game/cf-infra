/** The contract's rules for files. The app's process and the launcher both check them. All throw an error without a reason. */
export class UserFileRules {
  /** Of a text, as UTF-8. */
  readonly sizeLimit = 10_000_000;
  readonly #name = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+)?$/;

  path(path: unknown): string {
    if (typeof path !== 'string' || path.split('/').some((part) => part.length > 32 || !this.#name.test(part))) {
      throw new TypeError(`"${String(path).slice(0, 80)}" is not a path of a file: parts joined by "/", each with at most 32 lowercase letters, digits and single hyphens, with at most one extension`);
    }
    return path;
  }

  text(text: unknown): string {
    if (typeof text !== 'string' || !text.isWellFormed()) throw new TypeError('a file is text, without lone surrogates');
    if (Buffer.byteLength(text) > this.sizeLimit) throw new RangeError('a text has at most 10 000 000 bytes as UTF-8');
    return text;
  }

  bytes(count: unknown): number {
    if (!Number.isSafeInteger(count) || (count as number) < 0) throw new RangeError(`${String(count)} is not a number of bytes`);
    return count as number;
  }

  /** Undefined means that the app expects no file. */
  revision(revision: unknown, needed = false): string | undefined {
    if (typeof revision !== 'string' && (needed || revision !== undefined)) throw new TypeError('a revision is the text that the files gave');
    return revision as string | undefined;
  }
}
