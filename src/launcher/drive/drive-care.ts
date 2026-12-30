import type { ManifestEntry } from '../../relay/manifest-entry.ts';
import type { LogFile } from '../log-file.ts';
import type { SignIn } from '../sign-in.ts';
import type { ContentCache } from './content-cache.ts';
import type { DriveRequests } from './drive-requests.ts';
import type { DriveTransfer } from './drive-transfer.ts';
import type { ManifestCopy } from './manifest-copy.ts';

/**
 * Keeps the Google Drive of the user in step with the manifest: a while after something changed there, it lets the
 * relay remove what is not needed any more and write the backup, and brings back what is missing (docs/drive.md).
 */
export class DriveCare {
  readonly #signIn: SignIn;
  readonly #requests: DriveRequests;
  readonly #manifest: ManifestCopy;
  readonly #cache: ContentCache;
  readonly #transfer: DriveTransfer;
  readonly #connected: (user: string) => boolean;
  readonly #log: LogFile;
  readonly #pause: number;
  /** How often it asks the relay at most, which does a few files each time. */
  readonly #rounds = 20;
  #timer: NodeJS.Timeout | undefined;

  /** Takes whether the Google Drive of a user is connected, and how many milliseconds to wait, so that many changes are one. */
  constructor(signIn: SignIn, requests: DriveRequests, manifest: ManifestCopy, cache: ContentCache, transfer: DriveTransfer, connected: (user: string) => boolean, log: LogFile, pause = 60_000) {
    this.#signIn = signIn;
    this.#requests = requests;
    this.#manifest = manifest;
    this.#cache = cache;
    this.#transfer = transfer;
    this.#connected = connected;
    this.#log = log;
    this.#pause = pause;
  }

  /** Something changed that this user keeps, or did before. */
  async changed(before: ManifestEntry | undefined, now: ManifestEntry): Promise<void> {
    // It is coming already.
    if (this.#timer !== undefined) return;
    const user = (await this.#signIn.identity().catch(() => undefined))?.user;
    if (user !== undefined && (before?.keeper === user || now.keeper === user)) this.later();
  }

  /** Also after the launcher connected, because it can have missed something. */
  later(): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      void this.tidy().catch((error: Error) => this.#log.line(`Google Drive was not tidied: ${error.message}`));
    }, this.#pause).unref();
  }

  async tidy(): Promise<void> {
    const user = (await this.#signIn.identity())?.user;
    if (user !== undefined && this.#connected(user)) {
      let more = true;
      // A search of Google Drive can lag, and show again what is in the bin already.
      for (let count = 0; more && count < this.#rounds; count++) {
        const answer: { missing: { address: string; size: number }[]; more: boolean } = await this.#requests.json({ tidy: {} });
        for (const { address, size } of answer.missing) {
          const path = await this.#cache.path(address);
          if (path !== undefined) await this.#transfer.upload(path, address, size);
        }
        ({ more } = answer);
      }
    }
    // An old copy would not know what is needed.
    await this.#manifest.current();
    await this.#cache.clean((address) => this.#manifest.has(address));
  }
}
