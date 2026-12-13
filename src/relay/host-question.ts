import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { StateQuestion } from './state-question.ts';

/** What the relay sends to the host: the request, and what only the relay can say about it. */
export interface HostQuestion extends StateQuestion {
  /** The connection that the answer goes to. */
  readonly from: string;
  /** Who the user is, as Access verified it. Never taken from the message. */
  readonly identity: Identity;
}
