/** What the process of an app sends to the launcher. `id` says which request it is about. */
export type FromApp =
  | { readonly type: 'ready' }
  /** A message for a channel. Here, `id` counts those messages. */
  | { readonly type: 'produce'; readonly id: number; readonly channel: string; readonly state: string | Uint8Array }
  | { readonly type: 'head'; readonly id: number; readonly status: number; readonly headers: [string, string][] }
  | { readonly type: 'part'; readonly id: number; readonly data: Uint8Array }
  | { readonly type: 'end'; readonly id: number }
  /** The body stopped with an error, or there is no answer to a message. */
  | { readonly type: 'broken'; readonly id: number };
