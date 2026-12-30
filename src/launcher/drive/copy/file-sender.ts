import { open } from 'node:fs/promises';
import type { PeerLink } from './peer-link.ts';

/** Sends the contents of one file. The other side knows their size and address. */
export class FileSender {
  readonly #link: PeerLink;
  /** What every implementation of WebRTC accepts in one message. */
  readonly #partSize = 64 * 1024;
  /** How much can be on its way. The other side keeps that in memory if its disk is slower than the network. */
  readonly #ahead = 8 * 1024 * 1024;

  constructor(link: PeerLink) {
    this.#link = link;
  }

  async send(path: string): Promise<void> {
    const file = await open(path, 'r');
    try {
      await this.#link.open();
      const buffer = Buffer.allocUnsafe(this.#partSize);
      let [sent, taken] = [0, 0];
      for (;;) {
        const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        this.#link.check();
        while (sent - taken >= this.#ahead) taken = Number((await this.#link.read() as Record<string, unknown>).taken);
        this.#link.send(buffer.subarray(0, bytesRead));
        sent += bytesRead;
      }
      // Someone who did not get enough would wait for more.
      this.#link.send({ sent });
      while ((await this.#link.read() as Record<string, unknown>).complete !== true);
    } finally {
      await file.close();
    }
  }
}
