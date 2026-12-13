import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';

/** What the launcher sends to the process of an app. `id` says which request it is about. */
export type ToApp =
  | {
    readonly type: 'request';
    readonly id: number;
    readonly method: string;
    readonly url: string;
    readonly headers: [string, string][];
    readonly body: Uint8Array | undefined;
    readonly identity: Identity;
  }
  /** The browser has taken the last part of the body, so the next one can come. */
  | { readonly type: 'more'; readonly id: number }
  /** The browser does not want the answer any more. */
  | { readonly type: 'cancel'; readonly id: number };
