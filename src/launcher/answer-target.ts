import type { Writable } from 'node:stream';

/** Where the answer of an app goes: the browser, or something that collects it. */
export interface AnswerTarget extends Writable {
  readonly headersSent: boolean;
  writeHead(status: number, headers?: Record<string, string> | string[]): this;
  flushHeaders(): void;
}
