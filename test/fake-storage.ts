import type { CountStorage } from '../src/relay/count-storage.ts';

/** The storage of the relay, which stays when the relay is removed from memory. */
export class FakeStorage implements CountStorage {
  broken = false;
  writes = 0;
  readonly #values = new Map<string, string>();

  get(key: string): unknown {
    if (this.broken) throw new Error('Exceeded the account\'s spending cap for Durable Objects.');
    const value = this.#values.get(key);
    return value === undefined ? undefined : JSON.parse(value);
  }

  put(key: string, value: unknown): void {
    if (this.broken) throw new Error('Exceeded the account\'s spending cap for Durable Objects.');
    this.writes++;
    this.#values.set(key, JSON.stringify(value));
  }
}
