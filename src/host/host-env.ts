import type { Namespace } from './namespace.ts';

/** The bindings that every delivered Worker has. */
export interface HostEnv {
  readonly KV: Namespace;
}
