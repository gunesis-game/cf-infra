import { createHash } from 'node:crypto';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import type { ManifestEntry } from '../../relay/manifest-entry.ts';
import type { FilesOutcome } from '../app/files-outcome.ts';
import type { FilesUse } from '../app/files-use.ts';
import { UserFileRules } from '../app/user-file-rules.ts';
import type { InstalledApp } from '../installed-app.ts';
import type { LogFile } from '../log-file.ts';
import type { SignIn } from '../sign-in.ts';
import type { ContentCache } from './content-cache.ts';
import { FileFailure } from './file-failure.ts';
import type { FileSpace } from './file-space.ts';
import type { FolderPaths } from './folder-paths.ts';
import type { UserDrive } from './user-drive.ts';
import { WholeFile } from './whole-file.ts';

/**
 * The files of one process of an app, as the contract's `UserFiles` and `SharedUserFiles` ask. The app only learns the
 * contract's answers: never how, where, or why not.
 */
export class AppFiles {
  readonly #app: InstalledApp;
  readonly #folders: FolderPaths;
  readonly #drive: UserDrive;
  readonly #cache: ContentCache;
  readonly #signIn: SignIn;
  readonly #log: LogFile;
  readonly #rules = new UserFileRules();
  /** How often a file is looked up again that others change while it is fetched. */
  readonly #tries = 3;
  readonly #partSize: number;
  #stopped = false;

  /** Takes how many bytes to read at a time from a file of the app. */
  constructor(app: InstalledApp, folders: FolderPaths, drive: UserDrive, cache: ContentCache, signIn: SignIn, log: LogFile, partSize = 1024 * 1024) {
    this.#app = app;
    this.#folders = folders;
    this.#drive = drive;
    this.#cache = cache;
    this.#signIn = signIn;
    this.#log = log;
    this.#partSize = partSize;
  }

  /** `files` is an interface that the author declared. */
  async use(files: string, use: FilesUse): Promise<FilesOutcome> {
    try {
      const space = await this.#space(files);
      const shared = space.user === '';
      if (use.use === 'list') return { files: (await this.#drive.list(space)).map((entry) => this.#listed(entry)) };
      const path = this.#rules.path(use.path);
      if (use.use === 'read') return await this.#read(space, path);
      if (use.use === 'fetch') return await this.#fetch(space, path, use.target, this.#rules.bytes(use.maxBytes));
      const base = shared ? this.#rules.revision(use.revision, use.use === 'remove') : undefined;
      if (use.use === 'write') return { revision: await this.#write(space, path, this.#rules.text(use.text), base) };
      if (use.use === 'save') return { revision: await this.#save(space, path, use.source, base) };
      await this.#drive.remove(space, path, base);
      return {};
    } catch (error) {
      return this.#outcome(error as NodeJS.ErrnoException);
    }
  }

  /** The process has ended, so nothing more is put into its folders or saved for it. */
  stop(): void {
    this.#stopped = true;
  }

  async #space(files: string): Promise<FileSpace> {
    const { package: app, wiring } = this.#app;
    // The contract makes sure that an app with shared files is on a channel.
    if (wiring.sharedUserFiles.includes(files)) return { user: '', scope: wiring.channel!.name, files };
    const identity = await this.#signIn.identity().catch(() => undefined);
    if (identity === undefined) throw new FileFailure('unavailable', 'nobody is signed in');
    return { user: identity.user, scope: app, files };
  }

  #listed(entry: ManifestEntry): NonNullable<FilesOutcome['files']>[number] {
    const { path, size, keeper: user, email, at: savedAt } = entry;
    return { path, size, revision: this.#drive.revision(entry), savedBy: { user, email }, savedAt };
  }

  async #read(space: FileSpace, path: string): Promise<FilesOutcome> {
    return await this.#found(space, path, this.#rules.sizeLimit, async (entry) => {
      const content = await this.#drive.use(entry, () => this.#cache.read(entry.address));
      try {
        return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content), revision: this.#drive.revision(entry) };
      } catch {
        return { wrong: `"${path}" is not text as UTF-8` };
      }
    }) ?? {};
  }

  async #fetch(space: FileSpace, path: string, target: string, maxBytes: number): Promise<FilesOutcome> {
    await this.#folders.target(target);
    return await this.#found(space, path, maxBytes, async (entry) => {
      const copy = await this.#cache.unfinished();
      try {
        await this.#drive.use(entry, async () => await this.#cache.copy(entry.address, copy) || undefined);
        this.#goesOn();
        // Resolved again, because a link can have changed during a long copy.
        await rename(copy, await this.#folders.target(target));
      } catch (error) {
        await rm(copy, { force: true }).catch(() => {});
        throw error;
      }
      return { revision: this.#drive.revision(entry) };
    }) ?? {};
  }

  /** Calls `take` with the file as it is now. If it is changed while its contents are fetched, they can be gone, so then it is looked up again. */
  async #found(space: FileSpace, path: string, maxBytes: number, take: (entry: ManifestEntry) => Promise<FilesOutcome>): Promise<FilesOutcome | undefined> {
    let entry = await this.#drive.find(space, path);
    for (let count = 1; entry !== undefined; count++) {
      if (entry.size > maxBytes) throw new FileFailure('too-large', `the file has ${entry.size} bytes, more than the ${maxBytes} that the app accepts`);
      try {
        return await take(entry);
      } catch (error) {
        if (!(error instanceof FileFailure) || error.reason === 'full' || count === this.#tries) throw this.#fetching(error);
        const now = await this.#drive.find(space, path);
        if (now?.change === entry.change) throw this.#fetching(error);
        entry = now;
      }
    }
    return undefined;
  }

  /** `changed` is only for who changes a file. */
  #fetching(error: unknown): unknown {
    return error instanceof FileFailure && error.reason === 'changed' ? new FileFailure('unavailable', error.message) : error;
  }

  async #write(space: FileSpace, path: string, text: string, base: string | undefined): Promise<string> {
    const content = Buffer.from(text, 'utf8');
    return this.#keep(space, path, base, async (unfinished) => {
      await writeFile(unfinished, content, { flag: 'wx', mode: 0o600 });
      return { address: createHash('sha256').update(content).digest('hex'), size: content.length };
    });
  }

  async #save(space: FileSpace, path: string, source: string, base: string | undefined): Promise<string> {
    if (await this.#folders.file(source) === undefined) throw new Error(`there is no file at "${source}"`);
    return this.#keep(space, path, base, async (unfinished) => {
      const [from, to, hash] = [new WholeFile(() => this.#folders.file(source), this.#partSize), await open(unfinished, 'wx', 0o600), createHash('sha256')];
      try {
        const size = await from.open();
        for (let part = await from.next(); part !== undefined; part = await from.next()) {
          this.#goesOn();
          hash.update(part);
          await to.writeFile(part);
        }
        return { address: hash.digest('hex'), size };
      } finally {
        await from.close();
        await to.close();
      }
    });
  }

  /** Puts what `make` creates into the cache first, so that it can be sent to others too. */
  async #keep(space: FileSpace, path: string, base: string | undefined, make: (unfinished: string) => Promise<{ address: string; size: number }>): Promise<string> {
    const unfinished = await this.#cache.unfinished();
    try {
      const { address, size } = await make(unfinished);
      await this.#cache.add(unfinished, address);
      this.#goesOn();
      return await this.#drive.save(space, path, address, size, base);
    } catch (error) {
      await rm(unfinished, { force: true }).catch(() => {});
      throw error;
    }
  }

  #goesOn(): void {
    if (this.#stopped) throw new FileFailure('unavailable', 'the app has stopped');
  }

  #outcome(error: NodeJS.ErrnoException): FilesOutcome {
    if (error instanceof FileFailure) {
      this.#log.line(`files are not available (${error.reason}): ${error.message}`);
      return { reason: error.reason };
    }
    // Only an error of the disk has a code.
    if (error.code === undefined) return { wrong: error.message };
    this.#log.line(`files are not available: ${error.message}`);
    return { reason: error.code === 'ENOSPC' || error.code === 'EDQUOT' ? 'full' : 'unavailable' };
  }
}
