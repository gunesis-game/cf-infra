import type { FilesOutcome } from '../app/files-outcome.ts';

/** Files cannot be used, for one of the reasons of the contract. The message is for the log of the app. */
export class FileFailure extends Error {
  readonly reason: NonNullable<FilesOutcome['reason']>;

  constructor(reason: NonNullable<FilesOutcome['reason']>, message: string) {
    super(message);
    this.reason = reason;
  }
}
