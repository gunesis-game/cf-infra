/** The answer to the message with this `id`. The body goes next to it. On its way, `to` says which connection sent the message. */
export interface AnswerHead {
  readonly id: number;
  /** Null if the subscribers on that computer gave no answer. */
  readonly answer: { readonly status: number; readonly headers: [string, string][] } | null;
}
