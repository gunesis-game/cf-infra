import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { StateDescription } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-description.ts';
import type { InstalledApp } from '../installed-app.ts';

/** What the launcher sends to the process of an app. `id` says which request it is about. */
export type ToApp =
  /** Always the first. */
  | { readonly type: 'start'; readonly app: InstalledApp }
  | {
    readonly type: 'request';
    readonly id: number;
    readonly method: string;
    readonly url: string;
    readonly headers: [string, string][];
    readonly body: Uint8Array | undefined;
    readonly identity: Identity;
    /** Which data the request is for. Only the store gets such requests. */
    readonly state?: StateDescription;
  }
  /** The answer to the `ask` with this `id`. */
  | { readonly type: 'told'; readonly id: number; readonly status: number; readonly headers: [string, string][]; readonly body: Uint8Array }
  /** The browser has taken the last part of the body, so the next one can come. */
  | { readonly type: 'more'; readonly id: number }
  /** The browser does not want the answer any more. */
  | { readonly type: 'cancel'; readonly id: number };
