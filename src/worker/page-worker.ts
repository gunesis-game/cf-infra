import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { AccessTokens } from './access-tokens.ts';
import type { RelayNamespace } from './relay-namespace.ts';

/**
 * Tells a launcher who is signed in, and connects it to the relay.
 * Cloudflare only asks the Worker for paths that are not a static file.
 */
export class PageWorker {
  readonly #tokens: AccessTokens;
  /** Absent as long as the relay is not delivered. */
  readonly #relay: RelayNamespace | undefined;
  /** Until when the relay is not asked again after it said that it is closed, because that costs another request each time. */
  #closedUntil = 0;
  readonly #askAgain = 10 * 60 * 1000;

  constructor(tokens: AccessTokens, relay: RelayNamespace | undefined) {
    this.#tokens = tokens;
    this.#relay = relay;
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const relayed = pathname === '/relay' || pathname === '/relay/host';
    if (pathname !== '/identity' && !relayed) return this.#answer({ error: 'not found' }, 404);
    if (request.method !== 'GET') return this.#answer({ error: 'only GET is allowed' }, 405);
    // Access always sends this header. Without it, the request did not come through Access.
    const token = request.headers.get('cf-access-jwt-assertion');
    if (token === null) return this.#answer({ error: 'not signed in' }, 401);
    try {
      const identity = await this.#tokens.identity(token);
      if (identity === undefined) return this.#answer({ error: 'not signed in' }, 401);
      return relayed ? await this.#connect(request, pathname, identity) : this.#answer(identity);
    } catch (error) {
      console.error(String(error));
      return this.#answer({ error: 'the request cannot be handled now' }, 503);
    }
  }

  async #connect(request: Request, pathname: string, identity: Identity): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return this.#answer({ error: 'only for a WebSocket' }, 426);
    // Browsers always send this, and a launcher never does. Any website can open a WebSocket with the cookies of the user.
    if (request.headers.has('origin')) return this.#answer({ error: 'not for websites' }, 403);
    if (this.#relay === undefined) return this.#answer({ error: 'there is no relay' }, 503);
    if (Date.now() < this.#closedUntil) return this.#closed();
    // Nothing else of the request goes on, so the relay can trust what it gets.
    const headers = { upgrade: 'websocket', 'x-identity': encodeURIComponent(JSON.stringify(identity)) };
    const response = await this.#relay.get(this.#relay.idFromName('relay')).fetch(new Request(`https://relay.invalid${pathname}`, { headers }));
    if (response.status !== 429) return response;
    this.#closedUntil = Date.now() + this.#askAgain;
    return this.#closed();
  }

  #closed(): Response {
    return this.#answer({ error: 'the relay is closed, because it was used as much as it may be on one day' }, 429);
  }

  #answer(value: object, status = 200): Response {
    return Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  }
}
