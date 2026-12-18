import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { StopContext } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/stop-context.ts';
import type { StateProducer } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-producer.ts';
import type { KnownContexts } from './known-contexts.ts';
import type { MessageSender } from './message-sender.ts';

/** Sends what the app gives it to one channel, through the relay. */
export class RelayedProducer implements StateProducer<string> {
  readonly #channel: string;
  readonly #sender: MessageSender;
  readonly #contexts: KnownContexts;

  constructor(channel: string, sender: MessageSender, contexts: KnownContexts) {
    this.#channel = channel;
    this.#sender = sender;
    this.#contexts = contexts;
  }

  async produce(context: Context | StopContext, state: string | Uint8Array): Promise<Response | undefined> {
    this.#contexts.state(context);
    if (typeof state !== 'string' && !(state instanceof Uint8Array)) throw new TypeError('the state is not text or bytes');
    return this.#sender.send(this.#channel, state);
  }
}
