import type { LogMessageQueue } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/log-message-queue.ts';

/** A queue that lives as long as one request. It refuses messages when full, which also limits log volume. */
export class MemoryQueue<Level extends string> implements LogMessageQueue {
  readonly level: Level;
  readonly #limit: number;
  readonly #messages: Error[] = [];
  readonly #enqueued = new Set<(msg: Error) => void>();
  readonly #dequeued = new Set<(msg: Error) => void>();
  #accepted = 0;

  constructor(level: Level, limit: number) {
    this.level = level;
    this.#limit = limit;
  }

  enqueue(msg: Error): boolean {
    if (this.#accepted >= this.#limit) return false;
    this.#accepted++;
    this.#messages.push(msg);
    for (const callback of this.#enqueued) callback(msg);
    return true;
  }

  dequeue(): Error | undefined {
    const msg = this.#messages.shift();
    if (msg !== undefined) for (const callback of this.#dequeued) callback(msg);
    return msg;
  }

  onEnqueue(cb: (msg: Error) => void): () => void {
    this.#enqueued.add(cb);
    return () => this.#enqueued.delete(cb);
  }

  onDequeue(cb: (msg: Error) => void): () => void {
    this.#dequeued.add(cb);
    return () => this.#dequeued.delete(cb);
  }
}
