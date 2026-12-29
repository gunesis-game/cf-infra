/** What is decided when the launcher is built, and is the same on every computer. */
export interface Settings {
  /** The origin of the page, which is also where users sign in. */
  readonly page: string;
  /** The port of every app on the user's computer. */
  readonly port: number;
  /** How many milliseconds an app has before a planned stop, for its `beforeStop`. The same for every app. */
  readonly gracePeriod: number;
  /** The STUN server that tells a computer its public address, or nothing to only use the addresses that it knows. */
  readonly stun: string;
}
