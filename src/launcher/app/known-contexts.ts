import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { StateDescription } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-description.ts';

/** The contexts that the launcher made, and which data each is about, so that an app cannot pass off one of its own. */
export class KnownContexts {
  readonly #contexts = new WeakMap<Context, StateDescription | undefined>();

  add(context: Context, state: StateDescription | undefined): void {
    this.#contexts.set(context, state);
  }

  has(context: Context): boolean {
    return this.#contexts.has(context);
  }

  /** Undefined if the request is not for data, or the context is not one of ours. */
  state(context: Context): StateDescription | undefined {
    return this.#contexts.get(context);
  }
}
