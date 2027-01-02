import { DatabaseSync } from 'node:sqlite';
import type { RelayState } from '../src/relay/relay-state.ts';

/** The database of the relay, which stays when the relay is removed from memory. Cloudflare uses SQLite too. */
export class FakeSql {
  databaseSize = 0;
  /** How many calls changed something. */
  writes = 0;
  /** How SQLite finds the rows of each query. Cloudflare charges for every row that it reads on the way. */
  readonly plans = new Map<string, string>();
  readonly #database = new DatabaseSync(':memory:');

  exec: RelayState['storage']['sql']['exec'] = (query, ...values) => {
    if (!/^\s*SELECT/.test(query)) this.writes++;
    if (/^\s*(SELECT|UPDATE|DELETE)/.test(query)) this.plans.set(query, this.#database.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...values).map(({ detail }) => detail).join(', '));
    const rows = this.#database.prepare(query).all(...values) as Record<string, unknown>[];
    return { toArray: () => rows.map((row) => ({ ...row })) };
  };
}
