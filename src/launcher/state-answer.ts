/** The answer to a request of an app for its data. */
export interface StateAnswer {
  readonly status: number;
  readonly headers: [string, string][];
  readonly body: Uint8Array;
}
