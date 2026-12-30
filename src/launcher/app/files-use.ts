/** What an app asks for through the contract's `UserFiles` or `SharedUserFiles`. The launcher checks it, because the app is not trusted. */
export type FilesUse =
  | { readonly use: 'read'; readonly path: string }
  | { readonly use: 'write'; readonly path: string; readonly text: string; readonly revision?: string }
  /** `target` and `source` are full paths in a folder of the app. */
  | { readonly use: 'fetch'; readonly path: string; readonly target: string; readonly maxBytes: number }
  | { readonly use: 'save'; readonly path: string; readonly source: string; readonly revision?: string }
  | { readonly use: 'list' }
  | { readonly use: 'remove'; readonly path: string; readonly revision?: string };
