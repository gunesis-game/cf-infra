import type { KeyValueStore } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/key-value-store.ts';
import type { Namespace } from './namespace.ts';

/** The contract's key-value store, on the app's own Workers KV namespace. Exposes nothing else of KV. */
export class NamespaceStore implements KeyValueStore {
  readonly #namespace: Namespace;

  constructor(namespace: Namespace) {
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
