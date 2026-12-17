import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import { Refusal } from './refusal.ts';
import type { RelayNamespace } from './relay-namespace.ts';

/** Opens connections to the relay. */
export class RelayConnector {
  readonly #relay: RelayNamespace;
  readonly #share: number;
  /** Until when the relay is not asked again after it said that it is closed, because that costs another request each time. */
  #closedUntil = 0;
  readonly #askAgain = 10 * 60 * 1000;

  /** These connections are refused once `share` of what the relay may do on one day is used. */
  constructor(relay: RelayNamespace, share: number) {
    this.#relay = relay;
    this.#share = share;
  }

  /** Returns the answer that has the WebSocket. `drive` is the sealed copy of Google Drive that the launcher sent, which only the relay can open. */
  async connect(identity: Identity, drive?: string): Promise<Response> {
    if (Date.now() >= this.#closedUntil) {
      // Nothing else of the request goes on, so the relay can trust what it gets.
      const headers: Record<string, string> = { upgrade: 'websocket', 'x-identity': encodeURIComponent(JSON.stringify(identity)), 'x-share': String(this.#share) };
      if (drive !== undefined) headers['x-drive'] = drive;
      const response = await this.#relay.get(this.#relay.idFromName('relay')).fetch(new Request('https://relay.invalid/relay', { headers }));
      if (response.status !== 429) return response;
      this.#closedUntil = Date.now() + this.#askAgain;
    }
    throw new Refusal(429, 'the relay is closed, because it was used as much as it may be on one day');
  }
}
