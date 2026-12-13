import type { AppWiring } from './launcher/app-wiring.ts';

/** The part of what the contract package's `wiring` returns that is used here. */
export interface Wiring extends Pick<AppWiring, 'stateful' | 'hydration'> {
  readonly app: { readonly file: string; readonly takes: readonly string[] };
  /** What the contract calls the interface that brings requests from the relay to an app, and the folders that it asks for. */
  readonly stateStore?: { readonly name: string; readonly needs: readonly { readonly name: string }[] };
}
