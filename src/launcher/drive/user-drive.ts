import { rm } from 'node:fs/promises';
import type { ManifestEntry } from '../../relay/manifest-entry.ts';
import type { LogFile } from '../log-file.ts';
import type { ContentCache } from './content-cache.ts';
import type { DriveRequests } from './drive-requests.ts';
import type { DriveTransfer } from './drive-transfer.ts';
import { FileFailure } from './file-failure.ts';
import type { FileSpace } from './file-space.ts';
import type { ManifestCopy } from './manifest-copy.ts';
import type { PeerFiles } from './peer-files.ts';

/**
 * Drive, as one thing for all apps of this launcher (docs/drive.md): the manifest says which files there are, and their
 * contents come from the first of these that has them: this launcher, another one over WebRTC, or Google Drive.
 */
export class UserDrive {
  readonly #manifest: ManifestCopy;
  readonly #cache: ContentCache;
  readonly #peers: PeerFiles;
  readonly #transfer: DriveTransfer;
  readonly #requests: DriveRequests;
  readonly #log: LogFile;
  /** The contents that are on their way, so that they come once. */
  readonly #coming = new Map<string, Promise<void>>();

  constructor(manifest: ManifestCopy, cache: ContentCache, peers: PeerFiles, transfer: DriveTransfer, requests: DriveRequests, log: LogFile) {
    this.#manifest = manifest;
    this.#cache = cache;
    this.#peers = peers;
    this.#transfer = transfer;
    this.#requests = requests;
    this.#log = log;
  }

  async find(space: FileSpace, path: string): Promise<ManifestEntry | undefined> {
    await this.#manifest.current();
    return this.#manifest.find(space, path);
  }

  async list(space: FileSpace): Promise<ManifestEntry[]> {
    await this.#manifest.current();
    return this.#manifest.list(space);
  }

  revision(entry: ManifestEntry): string {
    return this.#manifest.revision(entry);
  }

  /** Calls `take` when the contents are here. That returns undefined if they are not good, and then they are fetched. */
  async use<Result>(entry: ManifestEntry, take: () => Promise<Result | undefined>): Promise<Result> {
    const taken = await take();
    if (taken !== undefined) return taken;
    const { address } = entry;
    let coming = this.#coming.get(address);
    if (coming === undefined) {
      coming = this.#fetch(entry).finally(() => this.#coming.delete(address));
      this.#coming.set(address, coming);
    }
    await coming;
    const later = await take();
    if (later === undefined) throw new FileFailure('unavailable', 'the contents are gone again');
    return later;
  }

  /** Saves contents that are in the cache. `base` is the revision that a shared file must have. Returns the new one. */
  async save(space: FileSpace, path: string, address: string, size: number, base: string | undefined): Promise<string> {
    const shared = space.user === '';
    if (shared) {
      // Before everything is sent. The relay checks it again at the end.
      const now = await this.find(space, path);
      if (base !== (now && this.revision(now))) throw new FileFailure('changed', 'somebody else changed the file');
    }
    const from = await this.#cache.path(address);
    if (from === undefined) throw new FileFailure('unavailable', 'the contents are gone again');
    const receipt = await this.#transfer.upload(from, address, size);
    const { scope, files } = space;
    return (await this.#requests.json({ save: { shared, scope, files, path, receipt, base } })).revision;
  }

  async remove({ user, scope, files }: FileSpace, path: string, base: string | undefined): Promise<void> {
    await this.#requests.ask({ remove: { shared: user === '', scope, files, path, base } });
  }

  async #fetch(entry: ManifestEntry): Promise<void> {
    const unfinished = await this.#cache.unfinished();
    try {
      if (!await this.#peers.fetch(entry, unfinished)) await this.#transfer.download(entry, unfinished);
      await this.#cache.add(unfinished, entry.address);
    } catch (error) {
      this.#log.line(`contents are not available: ${(error as Error).message}`);
      await rm(unfinished, { force: true }).catch(() => {});
      throw error;
    }
  }
}
