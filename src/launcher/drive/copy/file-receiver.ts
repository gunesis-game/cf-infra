import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { PeerLink } from './peer-link.ts';

/** Gets the contents of one file from another launcher, and believes nothing that it says. */
export class FileReceiver {
  readonly #link: PeerLink;
  /** After how many bytes it says how far it is. */
  readonly #step = 1024 * 1024;

  constructor(link: PeerLink) {
    this.#link = link;
  }

  /** Creates the file at `path`, with this size and address. After an error, a part of it can be there. */
  async receive(path: string, size: number, address: string): Promise<void> {
    const [to, hash] = [await open(path, 'wx', 0o600), createHash('sha256')];
    try {
      let [total, told] = [0, 0];
      while (total < size) {
        const message = await this.#link.read();
        if (!(message instanceof Buffer)) throw new Error('the other launcher sent too little');
        total += message.length;
        if (total > size) throw new Error('the other launcher sent too much');
        hash.update(message);
        await to.writeFile(message);
        if (total - told < this.#step) continue;
        told = total;
        this.#link.send({ taken: total });
      }
      if (hash.digest('hex') !== address) throw new Error('the other launcher sent other contents');
      if (size === 0) await this.#link.open();
      this.#link.send({ complete: true });
    } finally {
      await to.close();
    }
  }
}
