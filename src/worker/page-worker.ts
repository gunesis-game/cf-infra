import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { AccessTokens } from './access-tokens.ts';
import type { Audiences } from './audiences.ts';
import type { ChannelEntrance } from './channel-entrance.ts';
import { Refusal } from './refusal.ts';
import type { RelayConnector } from './relay-connector.ts';

/**
 * Tells a launcher who is signed in, connects it to the relay, and passes HTTP requests on to channels.
 * Cloudflare only asks the Worker for paths that are not a static file.
 */
export class PageWorker {
  readonly #tokens: AccessTokens;
  readonly #audiences: Audiences;
  readonly #relay: RelayConnector;
  readonly #entrance: ChannelEntrance;

  constructor(tokens: AccessTokens, audiences: Audiences, relay: RelayConnector, entrance: ChannelEntrance) {
    this.#tokens = tokens;
    this.#audiences = audiences;
    this.#relay = relay;
    this.#entrance = entrance;
  }

  async fetch(request: Request): Promise<Response> {
    try {
      return await this.#handle(request);
    } catch (error) {
      if (error instanceof Refusal) return this.#answer({ error: error.message }, error.status);
      console.error(String(error));
      return this.#answer({ error: 'the request cannot be handled now' }, 503);
    }
  }

  async #handle(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(this.#entrance.path)) {
      const identity = await this.#identity(request, 'POST', this.#audiences.channels);
      this.#refuseWebsites(request);
      return this.#entrance.send(request, identity);
    }
    if (pathname !== '/identity' && pathname !== '/relay') throw new Refusal(404, 'not found');
    const identity = await this.#identity(request, 'GET', this.#audiences.page);
    if (pathname === '/identity') return this.#answer(identity);
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new Refusal(426, 'only for a WebSocket');
    this.#refuseWebsites(request);
    return this.#relay.connect(identity, request.headers.get('x-drive') ?? undefined);
  }

  async #identity(request: Request, method: string, audience: string): Promise<Identity> {
    if (request.method !== method) throw new Refusal(405, `only ${method} is allowed`);
    // Access always sends this header. Without it, the request did not come through Access.
    const token = request.headers.get('cf-access-jwt-assertion');
    const identity = token === null ? undefined : await this.#tokens.identity(token, audience);
    if (identity === undefined) throw new Refusal(401, 'not signed in');
    return identity;
  }

  /** Browsers always say which site it is, except for some requests that only read. Any website can use the cookies of the user. */
  #refuseWebsites(request: Request): void {
    if (request.headers.has('origin')) throw new Refusal(403, 'not for websites');
  }

  #answer(value: object, status = 200): Response {
    return Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  }
}
