/** A message to a channel, on its way to the relay. What was put in it goes next to this, as bytes. */
export interface SentMessage {
  /** Which message of this connection it is. */
  readonly id: number;
  readonly channel: string;
  /** The package of the app that sends it, if it was an app. Only the computer there knows this, so it proves nothing. */
  readonly senderApp?: string;
  /** Whether the bytes are text. */
  readonly text: boolean;
}
