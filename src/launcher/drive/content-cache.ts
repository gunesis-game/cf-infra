import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import type { HomeFolder } from '../home-folder.ts';

/** Contents of files that this launcher saved or read, each in a file with its address as the name. No app can use this folder. */
export class ContentCache {
  readonly #home: HomeFolder;
  readonly #sizeLimit: number;
  readonly #folder = 'contents';
  /** On the same disk as the folders of the apps. The launcher empties it when it starts. */
  readonly #incoming = 'incoming';
  /** Contents this new can be of a file that is being saved, so that no manifest has them yet. In milliseconds. */
  readonly #new = 60 * 60_000;

  /** Takes how many bytes to keep at most. */
  constructor(home: HomeFolder, sizeLimit = 5_000_000_000) {
    this.#home = home;
    this.#sizeLimit = sizeLimit;
  }

  /** A path for contents that are not complete. */
  async unfinished(): Promise<string> {
    await mkdir(this.#home.in(this.#incoming), { recursive: true, mode: 0o700 });
    return this.#home.in(this.#incoming, randomUUID());
  }

  /** Takes a complete file, which must have this address. */
  async add(unfinished: string, address: string): Promise<void> {
    await mkdir(this.#home.in(this.#folder), { recursive: true, mode: 0o700 });
    try {
      await rename(unfinished, this.#home.in(this.#folder, address));
    } catch (error) {
      // Windows does not replace a file that is being sent. It has the same contents.
      if (await this.path(address) === undefined) throw error;
      await rm(unfinished, { force: true });
    }
  }

  /** Returns where the contents are, or undefined if they are not here. They count as used now. */
  async path(address: string): Promise<string | undefined> {
    const path = this.#home.in(this.#folder, address);
    try {
      await utimes(path, new Date(), new Date());
      return path;
    } catch {
      return undefined;
    }
  }

  async read(address: string): Promise<Buffer | undefined> {
    const path = await this.path(address);
    if (path === undefined) return undefined;
    const content = await readFile(path);
    return await this.#good(path, address, createHash('sha256').update(content).digest('hex')) ? content : undefined;
  }

  /** Creates a copy at `to`. Returns false if the contents are not here. After an error, a part of the copy can be there. */
  async copy(address: string, to: string): Promise<boolean> {
    const path = await this.path(address);
    if (path === undefined) return false;
    const hash = createHash('sha256');
    const [from, target] = [await open(path, 'r'), await open(to, 'wx', 0o600)];
    try {
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      for (;;) {
        const { bytesRead } = await from.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        hash.update(buffer.subarray(0, bytesRead));
        await target.writeFile(buffer.subarray(0, bytesRead));
      }
      await target.sync();
    } finally {
      await from.close();
      await target.close();
    }
    if (await this.#good(path, address, hash.digest('hex'))) return true;
    await rm(to, { force: true });
    return false;
  }

  /** Removes what no file has any more, and then what was not used for the longest time until the rest is small enough. */
  async clean(used: (address: string) => boolean): Promise<void> {
    const folder = this.#home.in(this.#folder);
    const names = await readdir(folder).catch(() => []);
    const all = (await Promise.all(names.map(async (name) => {
      const found = await stat(join(folder, name)).catch(() => undefined);
      return found === undefined ? [] : [{ name, size: found.size, at: found.mtimeMs }];
    }))).flat().sort((a, b) => b.at - a.at);
    let total = 0;
    for (const { name, size, at } of all) {
      total += size;
      if (Date.now() - at < this.#new || (used(name) && total <= this.#sizeLimit)) continue;
      total -= size;
      // One that is being sent stays until a later time.
      await rm(join(folder, name), { force: true }).catch(() => {});
    }
  }

  /** What was damaged on the disk is removed, and then comes from somewhere else. */
  async #good(path: string, address: string, found: string): Promise<boolean> {
    if (found === address) return true;
    await rm(path, { force: true });
    return false;
  }
}
