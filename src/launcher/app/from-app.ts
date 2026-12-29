import type { ShareUse } from './share-use.ts';

/** What the process of an app sends to the launcher. `id` says which request it is about. */
export type FromApp =
  | { readonly type: 'ready' }
  /** After a `stop`: `beforeStop` has settled, or the grace period is over, or the instance has none. */
  | { readonly type: 'stopped' }
  /** A message for a channel. Here, `id` counts those messages. */
  | { readonly type: 'produce'; readonly id: number; readonly channel: string; readonly state: string | Uint8Array }
  /** A use of the files of the user, in the interface `files`. `id` counts these together with the messages. */
  | { readonly type: 'files'; readonly id: number; readonly files: string; readonly use: 'read' | 'write' | 'list' | 'remove'; readonly name?: string; readonly text?: string }
  /** A use of the interface `share`, to offer or fetch a file. `id` counts these together with the messages. */
  | ({ readonly type: 'share'; readonly id: number; readonly share: string } & ShareUse)
  | { readonly type: 'head'; readonly id: number; readonly status: number; readonly headers: [string, string][] }
  | { readonly type: 'part'; readonly id: number; readonly data: Uint8Array }
  | { readonly type: 'end'; readonly id: number }
  /** The body stopped with an error, or there is no answer to a message. */
  | { readonly type: 'broken'; readonly id: number };
