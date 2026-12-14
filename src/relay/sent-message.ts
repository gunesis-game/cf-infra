/** A message that an app sends to a channel, on its way to the relay. What the app put in it goes next to this, as bytes. */
export interface SentMessage {
  /** Which message of this connection it is. */
  readonly id: number;
  readonly channel: string;
  /** The package of the app that sends it. Only the computer there knows this, so it proves nothing. */
  readonly senderApp: string;
  /** Whether the bytes are text. */
  readonly text: boolean;
}
