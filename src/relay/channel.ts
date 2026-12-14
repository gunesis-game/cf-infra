/** A channel that an app is on, as its author declared it. The same name is the same channel, whatever app it comes from. */
export interface Channel {
  /** A hub has one subscriber at a time. A group has any number, and each gets every message. */
  readonly kind: 'group' | 'hub';
  readonly name: string;
}
