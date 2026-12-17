import type { DriveAccess } from './drive-access.ts';
import type { MessageAnswer } from './message-answer.ts';

/** The answer of the channel `drive`, and what the connection keeps of Drive after it. */
export interface DriveAnswer {
  readonly answer: MessageAnswer;
  /** Undefined if it stays as it was, and null if the connection forgets it. */
  readonly access?: DriveAccess | null;
}
