import type { MessageAnswer } from '../relay/message-answer.ts';
import type { ReceivedMessage } from '../relay/received-message.ts';
import type { Subscription } from '../relay/subscription.ts';

/** Something on this computer that gets messages from the relay. */
export interface MessageTaker {
  /** What is subscribed now. */
  readonly list: readonly Subscription[];
  /** The relay does not give these packages any messages. */
  refuse(packages: readonly string[]): void;
  /** Throws an error if there is no answer, or the message is for something else. */
  deliver(message: ReceivedMessage, state: string | Uint8Array, sizeLimit: number): Promise<MessageAnswer>;
}
