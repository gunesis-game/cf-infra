import type { Channel } from './channel.ts';

/** An app that runs on a computer, and the channel that it is on. */
export interface Subscription extends Channel {
  /** The name of its package. */
  readonly app: string;
}
