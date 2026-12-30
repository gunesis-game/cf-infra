import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import type { ManifestEntry } from '../../relay/manifest-entry.ts';
import type { ManifestPage } from '../../relay/manifest-page.ts';
import type { DriveRequests } from './drive-requests.ts';
import type { FileSpace } from './file-space.ts';

/**
 * This launcher's copy of the manifest, of all files of everyone. The relay has the one that counts, and only sends
 * what changed (docs/drive.md). Before the copy is used, it is brought up to date, because it can have missed something.
 */
export class ManifestCopy {
  readonly #path: string;
  readonly #requests: DriveRequests;
  readonly #changed: (before: ManifestEntry | undefined, now: ManifestEntry) => void;
  readonly #columns = ['user', 'scope', 'files', 'path', 'address', 'size', 'change', 'keeper', 'email', 'at'] as const;
  #opened: DatabaseSync | undefined;
  #running: Promise<void> = Promise.resolve();
  #next: Promise<void> | undefined;

  /** Takes where to keep it, and what to call for each change that comes. */
  constructor(path: string, requests: DriveRequests, changed: (before: ManifestEntry | undefined, now: ManifestEntry) => void) {
    this.#path = path;
    this.#requests = requests;
    this.#changed = changed;
  }

  /** Resolves when the copy has every change that was made before this was called. */
  current(): Promise<void> {
    // Who asks before the next request goes out can share it.
    this.#next ??= this.#running.catch(() => {}).then(() => {
      this.#next = undefined;
      return this.#running = this.#update();
    });
    return this.#next;
  }

  find({ user, scope, files }: FileSpace, path: string): ManifestEntry | undefined {
    return this.#all("SELECT * FROM entries WHERE user = ? AND scope = ? AND files = ? AND path = ? AND address <> ''", user, scope, files, path)[0];
  }

  list({ user, scope, files }: FileSpace): ManifestEntry[] {
    return this.#all("SELECT * FROM entries WHERE user = ? AND scope = ? AND files = ? AND address <> ''", user, scope, files);
  }

  /** Whether any file has these contents. */
  has(address: string): boolean {
    return this.#all('SELECT * FROM entries WHERE address = ? LIMIT 1', address).length > 0;
  }

  /** The text that stands for a shared file as it is now, as the relay makes it. */
  revision({ change }: ManifestEntry): string {
    return `${this.#head.manifest}-${change}`;
  }

  /** A change that the relay told every launcher. One that does not follow the last is left out, and comes with the next request. */
  receive({ manifest, entry }: { manifest: string; entry: ManifestEntry }): void {
    const head = this.#head;
    if (manifest === head.manifest && entry.change === head.number + 1) this.#put([entry], manifest, entry.change);
  }

  close(): void {
    this.#opened?.close();
    this.#opened = undefined;
  }

  async #update(): Promise<void> {
    const { manifest, number } = this.#head;
    let [after, whole, more] = [number, false, true];
    while (more) {
      const page: ManifestPage = await this.#requests.json({ changes: { manifest: whole ? this.#head.manifest : manifest, after, whole } });
      if (page.reset) {
        this.#database.exec('DELETE FROM entries');
        whole = true;
      }
      ({ number: after, more } = page);
      // The number only counts when all pages are there. Until then, a new start begins again.
      this.#put(page.entries, page.manifest, more ? whole ? 0 : number : after);
    }
  }

  get #head(): { manifest: string; number: number } {
    return this.#database.prepare('SELECT manifest, number FROM head').get() as { manifest: string; number: number };
  }

  #put(entries: readonly ManifestEntry[], manifest: string, number: number): void {
    const database = this.#database;
    const befores = entries.map((entry) => this.#all('SELECT * FROM entries WHERE user = ? AND scope = ? AND files = ? AND path = ?', entry.user, entry.scope, entry.files, entry.path)[0]);
    const put = database.prepare(`INSERT OR REPLACE INTO entries (${this.#columns}) VALUES (${this.#columns.map(() => '?')})`);
    database.exec('BEGIN');
    try {
      for (const entry of entries) put.run(...this.#columns.map((column) => entry[column]));
      database.prepare('UPDATE head SET manifest = ?, number = ?').run(manifest, number);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
    entries.forEach((entry, index) => this.#changed(befores[index], entry));
  }

  #all(query: string, ...values: SQLInputValue[]): ManifestEntry[] {
    return this.#database.prepare(query).all(...values) as unknown as ManifestEntry[];
  }

  /** Opened when it is needed first, because a second launcher that starts by mistake ends before that. */
  get #database(): DatabaseSync {
    if (this.#opened !== undefined) return this.#opened;
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    try {
      return this.#opened = this.#open();
    } catch {
      // A damaged one is of no use, and the relay has everything.
      for (const end of ['', '-journal']) rmSync(this.#path + end, { force: true });
      return this.#opened = this.#open();
    }
  }

  #open(): DatabaseSync {
    const database = new DatabaseSync(this.#path);
    try {
      database.exec(`CREATE TABLE IF NOT EXISTS entries (user TEXT, scope TEXT, files TEXT, path TEXT, address TEXT, size INTEGER, change INTEGER, keeper TEXT, email TEXT, at INTEGER,
        PRIMARY KEY (user, scope, files, path)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS entries_address ON entries (address);
        CREATE TABLE IF NOT EXISTS head (manifest TEXT, number INTEGER);
        INSERT INTO head SELECT '', 0 WHERE NOT EXISTS (SELECT 1 FROM head);`);
      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }
}
