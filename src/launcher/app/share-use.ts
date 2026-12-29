/** What an app asks for through the contract's `FileShare`. The launcher checks it, because the app is not trusted. */
export type ShareUse =
  | { readonly use: 'offer'; readonly path: string }
  | { readonly use: 'withdraw'; readonly offer: string }
  | { readonly use: 'fetch'; readonly offer: string; readonly path: string; readonly maxBytes: number };
