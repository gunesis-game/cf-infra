import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { FileShare } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/file-share.ts';
import type { StopContext } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/stop-context.ts';
import type { KnownContexts } from './known-contexts.ts';
import type { MessageSender } from './message-sender.ts';

/** Lets the launcher offer and fetch files for the app, because the app cannot reach the folders of others. */
export class RelayedFileShare implements FileShare {
  readonly #name: string;
  readonly #sender: MessageSender;
  readonly #contexts: KnownContexts;

  constructor(name: string, sender: MessageSender, contexts: KnownContexts) {
    this.#name = name;
    this.#sender = sender;
    this.#contexts = contexts;
  }

  async offer(context: Context | StopContext, path: string): Promise<string> {
    this.#contexts.state(context);
    return (await this.#sender.share(this.#name, { use: 'offer', path })).offer!;
  }

  async withdraw(context: Context | StopContext, offer: string): Promise<void> {
    this.#contexts.state(context);
    await this.#sender.share(this.#name, { use: 'withdraw', offer });
  }

  async fetch(context: Context | StopContext, offer: string, path: string, maxBytes: number): Promise<void> {
    this.#contexts.state(context);
    await this.#sender.share(this.#name, { use: 'fetch', offer, path, maxBytes });
  }
}
