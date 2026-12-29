import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ShareOutcome } from './app/share-outcome.ts';
import type { ShareUse } from './app/share-use.ts';
import type { FileCopier } from './file-copier.ts';
import type { FileOffers } from './file-offers.ts';
import type { FolderPaths } from './folder-paths.ts';
import type { LogFile } from './log-file.ts';
import type { RemoteFiles } from './remote-files.ts';
import { ShareFailure } from './share-failure.ts';

/** Offers and fetches files for one process of an app, as the contract's `FileShare` asks (docs/file-share.md). */
export class SharedFiles {
  readonly #project: string;
  readonly #folders: FolderPaths;
  readonly #incoming: string;
  readonly #offers: FileOffers;
  readonly #copier: FileCopier;
  readonly #remote: RemoteFiles;
  readonly #log: LogFile;
  readonly #stopped = new AbortController();
  /** What ends each offer of this process. */
  readonly #own = new Map<string, AbortController>();

  /**
   * Takes the folder of the project that the app runs from, and the one for copies that are not done. No app can use
   * that one, and it is on the same disk as the folders of the apps.
   */
  constructor(project: string, folders: FolderPaths, incoming: string, offers: FileOffers, copier: FileCopier, remote: RemoteFiles, log: LogFile) {
    this.#project = project;
    this.#folders = folders;
    this.#incoming = incoming;
    this.#offers = offers;
    this.#copier = copier;
    this.#remote = remote;
    this.#log = log;
  }

  async use(use: ShareUse): Promise<ShareOutcome> {
    try {
      if (use.use === 'offer') return { offer: await this.#offer(use.path) };
      if (use.use === 'withdraw') this.#withdraw(use.offer);
      else await this.#fetch(use.offer, use.path, use.maxBytes);
      return {};
    } catch (error) {
      if (!(error instanceof ShareFailure)) return { wrong: (error as Error).message };
      this.#log.line(`a file was not fetched (${error.reason}): ${error.message}`);
      return { reason: error.reason };
    }
  }

  /** The process has ended. That ends its offers, and the copies from and to it. */
  stop(): void {
    this.#stopped.abort();
    for (const text of [...this.#own.keys()]) this.#withdraw(text);
  }

  async #offer(path: string): Promise<string> {
    if (await this.#folders.file(path) === undefined) throw new Error(`there is no file at "${path}"`);
    if (this.#stopped.signal.aborted) throw new Error('the app has stopped');
    const end = new AbortController();
    const text = this.#offers.add({ path, folders: this.#folders, project: this.#project, ended: end.signal });
    this.#own.set(text, end);
    return text;
  }

  #withdraw(text: string): void {
    this.#own.get(text)?.abort();
    this.#own.delete(text);
  }

  async #fetch(text: string, path: string, maxBytes: number): Promise<void> {
    if (typeof text !== 'string') throw new TypeError('an offer is the text that offer() returned');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError(`${String(maxBytes)} is not a number of bytes`);
    await this.#folders.target(path);
    const offer = this.#offers.get(text);
    const unfinished = join(this.#incoming, randomUUID());
    try {
      await mkdir(this.#incoming, { recursive: true, mode: 0o700 });
      if (offer === undefined) await this.#remote.fetch(text, this.#project, unfinished, maxBytes, this.#stopped.signal);
      else await this.#copier.copy(offer, unfinished, maxBytes, this.#stopped.signal);
      // Here, because Node.js refuses it in a process with permissions, which gets the files of other computers.
      const file = await open(unfinished, 'r+');
      await file.sync().finally(() => file.close());
      if (this.#stopped.signal.aborted) throw new Error('the app has stopped');
      // Resolved again, because a link can have changed during a long copy.
      await rename(unfinished, await this.#folders.target(path));
    } catch (error) {
      await rm(unfinished, { force: true }).catch(() => {});
      if (error instanceof ShareFailure) throw error;
      const { code, message } = error as NodeJS.ErrnoException;
      throw new ShareFailure(code === 'ENOSPC' || code === 'EDQUOT' ? 'full' : 'unavailable', message);
    }
  }
}
