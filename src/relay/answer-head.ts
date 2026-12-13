/** The answer to a `StateQuestion`. The body goes next to it. */
export interface AnswerHead {
  readonly id: number;
  readonly status: number;
  readonly headers: [string, string][];
}
