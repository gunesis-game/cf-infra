import { open } from 'node:fs/promises';
import type { FileOffer } from './file-offer.ts';
import { OfferedFile } from './offered-file.ts';
import { ShareFailure } from './share-failure.ts';

/** Copies an offered file on this computer. */
export class FileCopier {
  readonly #partSize: number;

  /** Takes how many bytes it reads at a time. */
  constructor(partSize = 1024 * 1024) {
    this.#partSize = partSize;
  }

  /** Creates the file at `path`. After an error, a part of it can be there. */
  async copy(offer: FileOffer, path: string, maxBytes: number, stopped: AbortSignal): Promise<void> {
    const from = new OfferedFile(() => offer.folders.file(offer.path), this.#partSize);
    try {
      const size = await from.open();
      if (size > maxBytes) throw new ShareFailure('too-large', `the file has ${size} bytes, more than the ${maxBytes} that the app accepts`);
      const to = await open(path, 'wx', 0o600);
      try {
        for (let part = await from.next(); part !== undefined; part = await from.next()) {
          this.#goesOn(offer, stopped);
          await to.writeFile(part);
        }
      } finally {
        await to.close();
      }
      this.#goesOn(offer, stopped);
    } finally {
      await from.close();
    }
  }

  #goesOn(offer: FileOffer, stopped: AbortSignal): void {
    if (offer.ended.aborted) throw new ShareFailure('gone', 'the offer ended during the copy');
    if (stopped.aborted) throw new ShareFailure('unavailable', 'the app that fetches the file has stopped');
  }
}
