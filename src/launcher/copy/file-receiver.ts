import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { ShareFailure } from '../share-failure.ts';
import type { PeerLink } from './peer-link.ts';

/** Gets one file from another computer, and believes nothing that it says. */
export class FileReceiver {
  readonly #link: PeerLink;
  /** After how many bytes it says how far it is. */
  readonly #step = 1024 * 1024;

  constructor(link: PeerLink) {
    this.#link = link;
  }

  /** Creates the file at `path`. After an error, a part of it can be there. */
  async receive(path: string, maxBytes: number): Promise<void> {
    const { size, reason } = await this.#link.read() as Record<string, unknown>;
    if (reason !== undefined) throw this.#refused(reason);
    if (!Number.isSafeInteger(size) || (size as number) < 0) throw new Error('the other computer did not say the size of the file');
    if ((size as number) > maxBytes) throw new ShareFailure('too-large', `the file has ${size} bytes, more than the ${maxBytes} that the app accepts`);
    const to = await open(path, 'wx', 0o600);
    try {
      await this.#write(to, size as number);
    } finally {
      await to.close();
    }
  }

  async #write(to: FileHandle, size: number): Promise<void> {
    const hash = createHash('sha256');
    let [total, told] = [0, 0];
    for (;;) {
      const message = await this.#link.read();
      if (!(message instanceof Buffer)) {
        if (message.reason !== undefined) throw this.#refused(message.reason);
        if (total !== size || message.sha256 !== hash.digest('hex')) throw new Error('the file did not arrive as it was sent');
        this.#link.send({ complete: true });
        return;
      }
      total += message.length;
      if (total > size) throw new Error('the other computer sent more than it said');
      hash.update(message);
      await to.writeFile(message);
      if (total - told < this.#step) continue;
      told = total;
      this.#link.send({ taken: total });
    }
  }

  #refused(reason: unknown): ShareFailure {
    return new ShareFailure(reason === 'gone' ? 'gone' : 'unavailable', 'the other computer stopped the copy');
  }
}
