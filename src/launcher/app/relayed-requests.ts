import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { Folder } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/folder.ts';
import type { StateDescription } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-description.ts';
import type { StateStore } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-store.ts';
import type { KnownContexts } from './known-contexts.ts';

/** For the central app: which data of which app a request is for, and where its own folders are. */
export class RelayedRequests implements StateStore<Readonly<Record<string, Folder>>> {
  readonly needs: Readonly<Record<string, Folder>>;
  readonly #contexts: KnownContexts;

  /** Takes the path of each folder, by the name of the need. */
  constructor(folders: Readonly<Record<string, string>>, contexts: KnownContexts) {
    this.needs = Object.freeze(Object.fromEntries(Object.entries(folders).map(([name, path]) => [name, Object.freeze({ path })])));
    this.#contexts = contexts;
  }

  describe(context: Context): StateDescription | undefined {
    return this.#contexts.state(context);
  }
}
