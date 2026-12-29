import type { ShareOutcome } from '../app/share-outcome.ts';

/** What the process that copies one file sends to the launcher. */
export type FromCopy =
  /** What the other side needs to connect. */
  | { readonly type: 'description'; readonly sdp: string }
  /** The whole file is there, or was sent. */
  | { readonly type: 'done' }
  | { readonly type: 'failed'; readonly message: string; readonly reason?: ShareOutcome['reason']; readonly code?: string };
