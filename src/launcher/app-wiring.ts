import type { StateField } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-field.ts';

/** What the launcher needs to create the Bootstrap class of an app, as the contract package's `wiring` reports it. */
export interface AppWiring {
  /** What its constructor takes, in that order: "Mount", or the names of the interfaces below. */
  readonly takes: readonly string[];
  /** The data that is kept for the app. */
  readonly stateful: readonly { readonly name: string; readonly fields: readonly StateField[] }[];
  /** What brings saved data back to the app, each with the name of the one in `stateful`. */
  readonly hydration: readonly { readonly name: string; readonly stateful: string }[];
  /** Only there if this app is the store, which keeps the data of all apps. Each of its needs is a folder. */
  readonly stateStore?: { readonly name: string; readonly needs: readonly { readonly name: string }[] };
}
