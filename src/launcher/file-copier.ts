import type { BigIntStats } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import type { FileOffer } from './file-offer.ts';
import { ShareFailure } from './share-failure.ts';

/** Copies an offered file on this computer, and makes sure that the copy is the whole file as it was at one moment. */
export class FileCopier {
  readonly #partSize: number;
  /**
   * How many milliseconds ago the last write must be before a copy starts. File times count in steps of up to 16 ms on
   * Windows, so a second write in the same step would look like the first.
   */
  readonly #settled = 50;

  /** Takes how many bytes it reads at a time. */
  constructor(partSize = 1024 * 1024) {
    this.#partSize = partSize;
  }

  /** Creates the file at `path`. After an error, a part of it can be there. */
  async copy(offer: FileOffer, path: string, maxBytes: number, stopped: AbortSignal): Promise<void> {
    const from = await open(await this.#source(offer), 'r');
    try {
      const before = await this.#start(from);
      if (before.size > BigInt(maxBytes)) throw new ShareFailure('too-large', `the file has ${before.size} bytes, more than the ${maxBytes} that the app accepts`);
      const to = await open(path, 'wx', 0o600);
      try {
        await this.#transfer(from, to, Number(before.size), offer, stopped);
        await to.sync();
      } finally {
        await to.close();
      }
      // The path is resolved again, because another file can have taken its place, or a link can lead elsewhere now.
      for (const now of [await from.stat({ bigint: true }), await stat(await this.#source(offer), { bigint: true })]) this.#compare(before, now);
      this.#goesOn(offer, stopped);
    } finally {
      await from.close();
    }
  }

  async #source({ path, folders }: FileOffer): Promise<string> {
    const source = await folders.file(path);
    if (source === undefined) throw new ShareFailure('gone', 'the offered file is not there any more');
    return source;
  }

  /** Waits once if the file was just written. */
  async #start(file: FileHandle): Promise<BigIntStats> {
    const first = await file.stat({ bigint: true });
    if (Math.abs(Date.now() - Number(first.mtimeMs)) >= this.#settled) return first;
    await wait(this.#settled);
    const second = await file.stat({ bigint: true });
    this.#compare(first, second);
    return second;
  }

  /** Never writes more than `size`, also if the file keeps growing. */
  async #transfer(from: FileHandle, to: FileHandle, size: number, offer: FileOffer, stopped: AbortSignal): Promise<void> {
    const buffer = Buffer.allocUnsafe(this.#partSize);
    for (let total = 0; ;) {
      this.#goesOn(offer, stopped);
      const { bytesRead } = await from.read(buffer, 0, buffer.length, null);
      total += bytesRead;
      if (total > size || (bytesRead === 0 && total < size)) throw this.#changed();
      if (bytesRead === 0) return;
      await to.writeFile(buffer.subarray(0, bytesRead));
    }
  }

  #goesOn(offer: FileOffer, stopped: AbortSignal): void {
    if (offer.ended.aborted) throw new ShareFailure('gone', 'the offer ended during the copy');
    if (stopped.aborted) throw new ShareFailure('unavailable', 'the app that fetches the file has stopped');
  }

  #compare(one: BigIntStats, other: BigIntStats): void {
    if (one.dev !== other.dev || one.ino !== other.ino || one.size !== other.size || one.mtimeNs !== other.mtimeNs) throw this.#changed();
  }

  #changed(): ShareFailure {
    return new ShareFailure('unavailable', 'the offered file changed during the copy');
  }
}
