import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { StopContext } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/stop-context.ts';

/** The contexts that the launcher made, and what was sent with each, so that an app cannot pass off one of its own. */
export class KnownContexts {
  readonly #contexts = new WeakMap<Context | StopContext, string | Uint8Array | undefined>();
  /** The contexts of stops that are over. */
  readonly #ended = new WeakSet<StopContext>();

  add(context: Context | StopContext, state: string | Uint8Array | undefined): void {
    this.#contexts.set(context, state);
  }

  /** From now on, the context of this stop is refused. */
  end(context: StopContext): void {
    this.#contexts.delete(context);
    this.#ended.add(context);
  }

  /** Returns what was sent, or undefined for an ordinary request or a stop. Throws an error if the context is not one of ours. */
  state(context: Context | StopContext): string | Uint8Array | undefined {
    if (this.#ended.has(context as StopContext)) throw new Error('the stop that this context belongs to is over: beforeStop() settled, or the grace period ended');
    if (!this.#contexts.has(context)) throw new TypeError('pass the same context that the handle() or beforeStop() of the app got');
    return this.#contexts.get(context);
  }
}
