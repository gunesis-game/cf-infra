import type { AnswerTarget } from './answer-target.ts';

/** An answer that the browser still waits for. */
export interface AppAnswer {
  readonly response: AnswerTarget;
  /** Called when the answer is complete, or can never be. */
  readonly done: () => void;
}
