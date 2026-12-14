import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { SentMessage } from './sent-message.ts';

/** A message as the relay passes it on, with what only the relay can say about it. */
export interface ReceivedMessage extends SentMessage {
  /** The connection that the answer goes to. */
  readonly from: string;
  /** Who is signed in where the message was sent, or to the program that sent it, as Access verified it. Never taken from the message. */
  readonly identity: Identity;
}
