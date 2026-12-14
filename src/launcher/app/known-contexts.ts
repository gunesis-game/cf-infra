import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';

/** The contexts that the launcher made, and what was sent with each, so that an app cannot pass off one of its own. */
export class KnownContexts {
  readonly #contexts = new WeakMap<Context, string | Uint8Array | undefined>();

  add(context: Context, state: string | Uint8Array | undefined): void {
    this.#contexts.set(context, state);
  }

  /** Returns what was sent, or undefined for an ordinary request. Throws an error if the context is not one of ours. */
  state(context: Context): string | Uint8Array | undefined {
    if (!this.#contexts.has(context)) throw new TypeError('pass the same context that the handle() of the app got');
    return this.#contexts.get(context);
  }
}
