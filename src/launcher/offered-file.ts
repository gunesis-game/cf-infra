import type { BigIntStats } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { ShareFailure } from './share-failure.ts';

/** Reads an offered file for one copy, and makes sure that what was read is the whole file as it was at one moment. */
export class OfferedFile {
  readonly #find: () => Promise<string | undefined>;
  readonly #buffer: Buffer;
  /**
   * How many milliseconds ago the last write must be before a copy starts. File times count in steps of up to 16 ms on
   * Windows, so a second write in the same step would look like the first.
   */
  readonly #settled = 50;
  #from: FileHandle | undefined;
  #before: BigIntStats | undefined;
  #read = 0n;

  /** Takes what gives the real path of the file, or undefined if it is not there any more, and how many bytes to read at a time. */
  constructor(find: () => Promise<string | undefined>, partSize: number) {
    this.#find = find;
    this.#buffer = Buffer.allocUnsafe(partSize);
  }

  /** Returns the size. */
  async open(): Promise<number> {
    this.#from = await open(await this.#path(), 'r');
    this.#before = await this.#from.stat({ bigint: true });
    if (Math.abs(Date.now() - Number(this.#before.mtimeMs)) < this.#settled) {
      await wait(this.#settled);
      this.#compare(await this.#from.stat({ bigint: true }));
    }
    return Number(this.#before.size);
  }

  /** Returns the next part, which is only good until the next call, or undefined after the last one. Never more than the size. */
  async next(): Promise<Buffer | undefined> {
    const { bytesRead } = await this.#from!.read(this.#buffer, 0, this.#buffer.length, null);
    this.#read += BigInt(bytesRead);
    if (this.#read > this.#before!.size) throw this.#changed();
    if (bytesRead > 0) return this.#buffer.subarray(0, bytesRead);
    if (this.#read < this.#before!.size) throw this.#changed();
    this.#compare(await this.#from!.stat({ bigint: true }));
    // The path is resolved again, because another file can have taken its place, or a link can lead elsewhere now.
    this.#compare(await stat(await this.#path(), { bigint: true }));
    return undefined;
  }

  async close(): Promise<void> {
    await this.#from?.close();
  }

  async #path(): Promise<string> {
    const path = await this.#find();
    if (path === undefined) throw new ShareFailure('gone', 'the offered file is not there any more');
    return path;
  }

  #compare(now: BigIntStats): void {
    const before = this.#before!;
    if (before.dev !== now.dev || before.ino !== now.ino || before.size !== now.size || before.mtimeNs !== now.mtimeNs) throw this.#changed();
  }

  #changed(): ShareFailure {
    return new ShareFailure('unavailable', 'the offered file changed during the copy');
  }
}
