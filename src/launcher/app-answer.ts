import type { ServerResponse } from 'node:http';

/** An answer that the browser still waits for. */
export interface AppAnswer {
  readonly response: ServerResponse;
  /** Called when the answer is complete, or can never be. */
  readonly done: () => void;
}
