import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { OfferedFile } from '../offered-file.ts';
import { ShareFailure } from '../share-failure.ts';
import type { PeerLink } from './peer-link.ts';

/** Sends one file: its size, then its bytes, and then their hash. Or why that is not possible. */
export class FileSender {
  readonly #link: PeerLink;
  /** What every implementation of WebRTC accepts in one message. */
  readonly #partSize = 64 * 1024;
  /** How much can be on its way. The other side keeps that in memory if its disk is slower than the network. */
  readonly #ahead = 8 * 1024 * 1024;

  constructor(link: PeerLink) {
    this.#link = link;
  }

  /** Takes the real path. The launcher checked that it may be read. */
  async send(path: string): Promise<void> {
    const file = new OfferedFile(async () => existsSync(path) ? path : undefined, this.#partSize);
    try {
      await this.#link.open();
      this.#link.send({ size: await file.open() });
      const hash = createHash('sha256');
      let [sent, taken] = [0, 0];
      for (let part = await file.next(); part !== undefined; part = await file.next()) {
        this.#link.check();
        while (sent - taken >= this.#ahead) taken = Number((await this.#link.read() as Record<string, unknown>).taken);
        hash.update(part);
        this.#link.send(part);
        sent += part.length;
      }
      this.#link.check();
      this.#link.send({ sha256: hash.digest('hex') });
      while ((await this.#link.read() as Record<string, unknown>).complete !== true);
    } catch (error) {
      try {
        // The other side needs to know no more than this.
        this.#link.send({ reason: error instanceof ShareFailure ? error.reason : 'unavailable' });
      } catch {
        // It has gone.
      }
      throw error;
    } finally {
      await file.close();
    }
  }
}
