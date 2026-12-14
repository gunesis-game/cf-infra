/** The answer to a `StateQuestion`. The body goes next to it. On its way, `to` says which connection asked. */
export interface AnswerHead {
  readonly id: number;
  readonly status: number;
  readonly headers: [string, string][];
}
