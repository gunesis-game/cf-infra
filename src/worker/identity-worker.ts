import type { AccessTokens } from './access-tokens.ts';

/** Tells a launcher who is signed in. Cloudflare only asks the Worker for paths that are not a static file. */
export class IdentityWorker {
  readonly #tokens: AccessTokens;

  constructor(tokens: AccessTokens) {
    this.#tokens = tokens;
  }

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== '/identity') return this.#answer({ error: 'not found' }, 404);
    if (request.method !== 'GET') return this.#answer({ error: 'only GET is allowed' }, 405);
    // Access always sends this header. Without it, the request did not come through Access.
    const token = request.headers.get('cf-access-jwt-assertion');
    if (token === null) return this.#answer({ error: 'not signed in' }, 401);
    try {
      const identity = await this.#tokens.identity(token);
      return identity === undefined ? this.#answer({ error: 'not signed in' }, 401) : this.#answer(identity);
    } catch (error) {
      console.error(String(error));
      return this.#answer({ error: 'the sign-in cannot be checked now' }, 503);
    }
  }

  #answer(value: object, status = 200): Response {
    return Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  }
}
