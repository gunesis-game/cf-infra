/** A request that an app handed over to a `Stateful` object, as it travels through the relay. The body goes next to it. */
export interface StateQuestion {
  /** Which request of this connection it is. */
  readonly id: number;
  /** The name of the app's package. */
  readonly app: string;
  readonly version: string;
  /** The name of the app's interface that extends `Stateful`. */
  readonly name: string;
  readonly method: string;
  readonly url: string;
  readonly headers: [string, string][];
}
