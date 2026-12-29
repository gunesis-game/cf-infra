import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { InstalledApp } from '../installed-app.ts';
import type { FilesOutcome } from './files-outcome.ts';
import type { ShareOutcome } from './share-outcome.ts';
import type { MessageAnswer } from '../../relay/message-answer.ts';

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
    /** What was sent and by which app, if this is a message from the channel of the app. */
    readonly message?: { readonly senderApp: string | undefined; readonly state: string | Uint8Array };
  }
  /** What happened to the `produce` with this `id`. Without an answer and an error, nobody is subscribed. */
  | { readonly type: 'produced'; readonly id: number; readonly answer?: MessageAnswer; readonly error?: string }
  /** What happened to the `files` with this `id`. */
  | ({ readonly type: 'filed'; readonly id: number } & FilesOutcome)
  /** What happened to the `share` with this `id`. */
  | ({ readonly type: 'shared'; readonly id: number } & ShareOutcome)
  /** The browser has taken the last part of the body, so the next one can come. */
  | { readonly type: 'more'; readonly id: number }
  /** The browser does not want the answer any more. */
  | { readonly type: 'cancel'; readonly id: number }
  /** A planned stop: no more requests come. `identity` is the user signed in on this computer. */
  | { readonly type: 'stop'; readonly identity: Identity; readonly gracePeriod: number };
