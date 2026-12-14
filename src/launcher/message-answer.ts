/** The answer of an app to a message. */
export interface MessageAnswer {
  readonly status: number;
  readonly headers: [string, string][];
  readonly body: Uint8Array;
}
