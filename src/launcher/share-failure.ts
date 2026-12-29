import type { ShareOutcome } from './app/share-outcome.ts';

/** A file cannot be fetched, for one of the reasons of the contract. The message is for the log of the app that fetches it. */
export class ShareFailure extends Error {
  readonly reason: NonNullable<ShareOutcome['reason']>;

  constructor(reason: NonNullable<ShareOutcome['reason']>, message: string) {
    super(message);
    this.reason = reason;
  }
}
