import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';

/** What a use of files gave. Without a `wrong` and a `reason`, it worked. */
export interface FilesOutcome {
  /** What `read` found. Undefined if there is no such file. */
  readonly text?: string;
  /** Of the file that was read, fetched, written or saved. Undefined if there is no such file. */
  readonly revision?: string;
  /** What `list` found. An app only gets the last three for shared files. */
  readonly files?: readonly { readonly path: string; readonly size: number; readonly revision: string; readonly savedBy: Identity; readonly savedAt: number }[];
  /** What is wrong with what the app gave, or with the text of the file. */
  readonly wrong?: string;
  /** Why it did not work, as the contract says. */
  readonly reason?: 'not-allowed' | 'full' | 'changed' | 'too-large' | 'unavailable';
}
