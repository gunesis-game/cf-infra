import type { KeyValueStore } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/key-value-store.ts';

/** The contract's key-value store, on the app's own Workers KV namespace. The namespace can do more, which the app must not reach. */
export class NamespaceStore implements KeyValueStore {
  readonly #namespace: KeyValueStore;

  constructor(namespace: KeyValueStore) {
    this.#namespace = namespace;
  }

  get(key: string): Promise<string | null> {
    return this.#namespace.get(key);
  }

  put(key: string, value: string): Promise<void> {
    return this.#namespace.put(key, value);
  }

  delete(key: string): Promise<void> {
    return this.#namespace.delete(key);
  }
}
