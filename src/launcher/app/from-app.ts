/** What the process of an app sends to the launcher. `id` says which request it is about. */
export type FromApp =
  | { readonly type: 'ready' }
  /** This app answers the questions of other apps about their data. */
  | { readonly type: 'answers' }
  /** A request for the data of the interface `name`. Here, `id` counts those requests. */
  | {
    readonly type: 'ask';
    readonly id: number;
    readonly name: string;
    readonly method: string;
    readonly url: string;
    readonly headers: [string, string][];
    readonly body: Uint8Array;
  }
  | { readonly type: 'head'; readonly id: number; readonly status: number; readonly headers: [string, string][] }
  | { readonly type: 'part'; readonly id: number; readonly data: Uint8Array }
  | { readonly type: 'end'; readonly id: number }
  /** The body stopped with an error. */
  | { readonly type: 'broken'; readonly id: number };
