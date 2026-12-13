import type { AppWiring } from './launcher/app-wiring.ts';

/** The part of what the contract package's `wiring` returns that is used here. */
export interface Wiring extends Omit<AppWiring, 'takes'> {
  readonly app: { readonly file: string; readonly takes: readonly string[] };
}
