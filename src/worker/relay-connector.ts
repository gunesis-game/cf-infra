import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import { Refusal } from './refusal.ts';
import type { RelayNamespace } from './relay-namespace.ts';

/** Opens connections to the relay. */
export class RelayConnector {
  readonly #relay: RelayNamespace | undefined;
  readonly #share: number;
  /** Until when the relay is not asked again after it said that it is closed, because that costs another request each time. */
  #closedUntil = 0;
  readonly #askAgain = 10 * 60 * 1000;

  /** `relay` is absent as long as it is not delivered. These connections are refused once `share` of what the relay may do on one day is used. */
  constructor(relay: RelayNamespace | undefined, share: number) {
    this.#relay = relay;
    this.#share = share;
  }

  /** Returns the answer that has the WebSocket. */
  async connect(identity: Identity): Promise<Response> {
    if (this.#relay === undefined) throw new Refusal(503, 'there is no relay');
    if (Date.now() >= this.#closedUntil) {
      // Nothing else of the request goes on, so the relay can trust what it gets.
      const headers = { upgrade: 'websocket', 'x-identity': encodeURIComponent(JSON.stringify(identity)), 'x-share': String(this.#share) };
      const response = await this.#relay.get(this.#relay.idFromName('relay')).fetch(new Request('https://relay.invalid/relay', { headers }));
      if (response.status !== 429) return response;
      this.#closedUntil = Date.now() + this.#askAgain;
    }
    throw new Refusal(429, 'the relay is closed, because it was used as much as it may be on one day');
  }
}
