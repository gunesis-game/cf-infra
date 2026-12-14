import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { StateQuestion } from './state-question.ts';

/** A question as the relay passes it on, with what only the relay can say about it. */
export interface ReceivedQuestion extends StateQuestion {
  /** The connection that the answer goes to. */
  readonly from: string;
  /** Who the user is, as Access verified it. Never taken from the message. */
  readonly identity: Identity;
}
