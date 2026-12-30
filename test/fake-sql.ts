import { DatabaseSync } from 'node:sqlite';
import type { RelayState } from '../src/relay/relay-state.ts';

/** The database of the relay, which stays when the relay is removed from memory. Cloudflare uses SQLite too. */
export class FakeSql {
  databaseSize = 0;
  /** How many calls changed something. */
  writes = 0;
  readonly #database = new DatabaseSync(':memory:');

  exec: RelayState['storage']['sql']['exec'] = (query, ...values) => {
    if (!/^\s*SELECT/.test(query)) this.writes++;
    const rows = this.#database.prepare(query).all(...values) as Record<string, unknown>[];
    return { toArray: () => rows.map((row) => ({ ...row })) };
  };
}
