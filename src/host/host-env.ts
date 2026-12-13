import type { KeyValueStore } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/key-value-store.ts';

/** The bindings that every delivered Worker has. */
export interface HostEnv {
  /** A Workers KV namespace, of which the host only uses what the contract offers. */
  readonly KV: KeyValueStore;
}
