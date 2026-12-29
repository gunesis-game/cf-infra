/** What the process that watches the programs of an app sends to the launcher. */
export type FromWatch =
  /** Everything that the app starts from now on is seen. */
  | { readonly type: 'watching' }
  /** Whether any program of the app runs. */
  | { readonly type: 'busy'; readonly busy: boolean }
  /** This program is not one that the author named, and was ended. */
  | { readonly type: 'foreign'; readonly path: string }
  /** A program had ended before its path could be read. */
  | { readonly type: 'unknown' }
  /** The app had ended, and these programs of it still ran, so they were ended. */
  | { readonly type: 'left'; readonly paths: readonly string[] };
