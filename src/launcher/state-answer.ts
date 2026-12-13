/** The answer of the store to a request of an app. */
export interface StateAnswer {
  readonly status: number;
  readonly headers: [string, string][];
  readonly body: Uint8Array;
}
