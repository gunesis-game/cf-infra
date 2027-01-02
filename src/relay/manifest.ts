import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { ManifestEntry } from './manifest-entry.ts';
import type { ManifestHead } from './manifest-head.ts';
import type { ManifestKey } from './manifest-key.ts';
import type { ManifestPage } from './manifest-page.ts';
import type { RelayState } from './relay-state.ts';
import type { StoredContents } from './stored-contents.ts';

/**
 * The one manifest of all files in Drive: which there are, and which contents each has (docs/drive.md). What is not in
 * it does not exist. Nothing here waits for anything, so two changes cannot cross each other, and Cloudflare keeps all
 * of a change or nothing.
 */
export class Manifest {
  readonly #state: RelayState;
  readonly #key = 'manifest';
  readonly #columns = 'user, scope, files, path, address, size, change, keeper, email, at';
  /** A change writes less than 10 rows, and our ceiling is 50,000 a day: half of what the Free plan has. */
  readonly #changesPerDay = 5000;
  /** Half of what is included, in bytes. */
  readonly #sizeLimit = 2_500_000_000;
  readonly #pageSize = 2000;
  /** How long a removed file is known, so that launchers that were away hear of it. */
  readonly #memory = 30 * 24 * 60 * 60 * 1000;
  #ready = false;

  constructor(state: RelayState) {
    this.#state = state;
  }

  /** Undefined if there is no such file. */
  entry(key: ManifestKey): ManifestEntry | undefined {
    return this.#rows(`SELECT ${this.#columns} FROM entries WHERE user = ? AND scope = ? AND files = ? AND path = ? AND address <> ''`, ...this.#values(key))[0];
  }

  /** The identifier of its contents at Google, in the Drive of its keeper. No launcher gets it. */
  stored(key: ManifestKey): string {
    return String(this.#sql('SELECT drive FROM entries WHERE user = ? AND scope = ? AND files = ? AND path = ?', ...this.#values(key))[0]?.drive ?? '');
  }

  /** The text that stands for a shared file as it is now. It never comes back, also when the file has the same contents again. */
  revision({ change }: ManifestEntry): string {
    return `${this.#head().id}-${change}`;
  }

  get id(): string {
    return this.#head().id;
  }

  /** What came after the change that a copy of `manifest` has. `whole` if the copy started again, and this is a later page. */
  changes(manifest: unknown, after: number, whole: boolean): ManifestPage {
    const { id, number, forgotten } = this.#head();
    // A copy that is ahead was made before the storage was put back to an earlier moment.
    const reset = manifest !== id || after > number || (!whole && after < forgotten);
    const entries = this.#rows(`SELECT ${this.#columns} FROM entries WHERE change > ? ORDER BY change LIMIT ?`, reset ? 0 : after, this.#pageSize);
    const more = entries.length === this.#pageSize;
    return { manifest: id, reset, entries, number: more ? entries.at(-1)!.change : number, more };
  }

  /**
   * Gives the file these contents, or removes it without any. `base` is the revision that a shared file must have, or
   * undefined if it must not be there. Returns the new entry, or the status that says why not.
   */
  change(key: ManifestKey, contents: StoredContents | undefined, { user, email }: Identity, base: string | undefined): ManifestEntry | 409 | 503 | 507 {
    const before = this.entry(key);
    const shared = key.user === '';
    if (shared && base !== (before && this.revision(before))) return 409;
    const head = this.#today();
    if (head.number - head.start >= this.#changesPerDay) {
      console.error('drive: no more changes today, because the manifest was changed as often as it may be on one day');
      return 503;
    }
    if (contents !== undefined && this.#state.storage.sql.databaseSize > this.#sizeLimit) return 507;
    const change = head.number + 1;
    const { address = '', size = 0, id = '' } = contents ?? {};
    const entry: ManifestEntry = { ...key, address, size, change, keeper: contents ? user : '', email: contents && shared ? email : '', at: Date.now() };
    this.#sql(`INSERT OR REPLACE INTO entries (${this.#columns}, drive) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...this.#values(key), entry.address, entry.size, entry.change, entry.keeper, entry.email, entry.at, id);
    this.#state.storage.kv.put(this.#key, { ...head, number: change } satisfies ManifestHead);
    return entry;
  }

  /** Every file whose contents are in the Google Drive of this user, private and shared. */
  kept(user: string): ManifestEntry[] {
    return this.#rows(`SELECT ${this.#columns} FROM entries WHERE keeper = ? ORDER BY user, scope, files, path`, user);
  }

  /** The contents are at Google under this identifier now. That is no change of any file. */
  keep(user: string, { address, id }: StoredContents): void {
    this.#sql('UPDATE entries SET drive = ? WHERE keeper = ? AND address = ? AND drive <> ?', id, user, address, id);
  }

  /** On the first change of a day, forgets the files that were removed long ago. */
  #today(): ManifestHead {
    const head = this.#head();
    const day = new Date().toISOString().slice(0, 10);
    if (head.day === day) return head;
    const before = Date.now() - this.#memory;
    const last = Number(this.#sql("SELECT MAX(change) AS last FROM entries WHERE address = '' AND at < ?", before)[0]?.last ?? 0);
    if (last > 0) this.#sql("DELETE FROM entries WHERE address = '' AND at < ?", before);
    return { ...head, forgotten: Math.max(head.forgotten, last), day, start: head.number };
  }

  #head(): ManifestHead {
    const kept = this.#state.storage.kv.get(this.#key) as ManifestHead | undefined;
    if (kept !== undefined) return kept;
    const head: ManifestHead = { id: crypto.randomUUID(), number: 0, forgotten: 0, day: '', start: 0 };
    this.#state.storage.kv.put(this.#key, head);
    return head;
  }

  #values({ user, scope, files, path }: ManifestKey): string[] {
    return [user, scope, files, path];
  }

  #rows(query: string, ...values: (string | number)[]): ManifestEntry[] {
    return this.#sql(query, ...values) as unknown as ManifestEntry[];
  }

  /** Makes the table the first time, so that messages of apps cause no calls to the storage. */
  #sql(query: string, ...values: (string | number)[]): Record<string, unknown>[] {
    const { sql } = this.#state.storage;
    if (!this.#ready) {
      sql.exec(`CREATE TABLE IF NOT EXISTS entries (user TEXT NOT NULL, scope TEXT NOT NULL, files TEXT NOT NULL, path TEXT NOT NULL,
        address TEXT NOT NULL, size INTEGER NOT NULL, change INTEGER NOT NULL, keeper TEXT NOT NULL, email TEXT NOT NULL, at INTEGER NOT NULL, drive TEXT NOT NULL,
        PRIMARY KEY (user, scope, files, path)) WITHOUT ROWID`);
      sql.exec('CREATE INDEX IF NOT EXISTS entries_change ON entries (change)');
      // With the address, because tidying looks up each file of a user, and would otherwise read all of them for each.
      sql.exec('CREATE INDEX IF NOT EXISTS entries_kept ON entries (keeper, address)');
      this.#ready = true;
    }
    return sql.exec(query, ...values).toArray();
  }
}
