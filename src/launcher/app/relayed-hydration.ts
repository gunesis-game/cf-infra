import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { Hydration } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/hydration.ts';
import type { Stateful } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/stateful.ts';
import type { KnownContexts } from './known-contexts.ts';
import type { StateRequests } from './state-requests.ts';
import { StateUnavailable } from './state-unavailable.ts';

/** Brings the items of one interface back to the app, as the relay delivered them. */
export class RelayedHydration implements Hydration<Stateful<{}>> {
  readonly #stateful: string;
  readonly #requests: StateRequests;
  readonly #contexts: KnownContexts;

  /** Takes the name of the interface that describes the items. */
  constructor(stateful: string, requests: StateRequests, contexts: KnownContexts) {
    this.#stateful = stateful;
    this.#requests = requests;
    this.#contexts = contexts;
  }

  async handle(context: Context): Promise<{ readonly id: string; readonly user: string }[]> {
    if (!this.#contexts.has(context)) throw new TypeError('pass the same context that the handle() of the app got');
    // Without the query, which can ask for one item.
    const url = new URL(context.request.url);
    url.search = '';
    const response = await this.#requests.ask(this.#stateful, new Request(url));
    if (response.status !== 200) throw new StateUnavailable(response.status === 403 ? 403 : 503);
    try {
      return await response.json();
    } catch {
      throw new StateUnavailable(503);
    }
  }
}
