import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { Stateful } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/stateful.ts';
import type { StateRequests } from './state-requests.ts';

/** The data of one interface of the app, which is on another computer. */
export class RelayedState implements Stateful<unknown> {
  readonly #name: string;
  readonly #requests: StateRequests;

  constructor(name: string, requests: StateRequests) {
    this.#name = name;
    this.#requests = requests;
  }

  handle({ request }: Context): Promise<Response> {
    return this.#requests.ask(this.#name, request);
  }
}
