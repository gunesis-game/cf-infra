import type { Logger } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/logger.ts';
import { MemoryQueue } from './memory-queue.ts';

/** Writes every message to the console, which is Workers Logs, as soon as the app enqueues it. */
export class RequestLogger implements Logger {
  /** Per level and request. Keeps an app that logs in a loop far from the included log volume. */
  readonly #messageLimit = 50;
  readonly #lengthLimit = 2000;
  readonly info = this.#queue('info');
  readonly warn = this.#queue('warn');
  readonly error = this.#queue('error');

  #queue<Level extends 'info' | 'warn' | 'error'>(level: Level): MemoryQueue<Level> {
    const queue = new MemoryQueue(level, this.#messageLimit);
    queue.onEnqueue((msg) => console[level](String(msg?.stack ?? msg).slice(0, this.#lengthLimit)));
    return queue;
  }
}
