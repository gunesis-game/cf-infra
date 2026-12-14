import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';

/**
 * Finds out who a request is from, with the token that Cloudflare Access signed.
 * Done here because Cloudflare gives a Worker with static files no `ctx.access`.
 */
export class AccessTokens {
  readonly #issuer: string;
  readonly #fetch: (url: string) => Promise<Response>;
  /** Access replaces its keys every few weeks, and a key can be withdrawn. */
  readonly #keepKeys = 60 * 60 * 1000;
  /** How soon the keys are asked for again when one is missing. */
  readonly #askAgain = 60 * 1000;
  #keys = new Map<string, CryptoKey>();
  #asked = -Infinity;

  constructor(issuer: string, fetcher: (url: string) => Promise<Response>) {
    this.#issuer = issuer;
    this.#fetch = fetcher;
  }

  /** `audience` is the tag of the Access application that the token must be for. Undefined if the token does not prove who the user is. Throws an error if the keys cannot be read now. */
  async identity(token: string, audience: string): Promise<Identity | undefined> {
    const [head, body, signature, ...rest] = token.split('.');
    const [header, claims] = [this.#json(head), this.#json(body)];
    const signed = this.#bytes(signature);
    if (header === undefined || claims === undefined || signed === undefined || rest.length > 0) return undefined;
    // Never the algorithm that the token itself asks for.
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return undefined;
    const key = await this.#key(header.kid);
    if (key === undefined) return undefined;
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signed, new TextEncoder().encode(`${head}.${body}`))) return undefined;
    const now = Date.now() / 1000;
    const { iss, aud, exp, nbf, type, sub: user, email } = claims;
    if (iss !== this.#issuer || type !== 'app' || !Array.isArray(aud) || !aud.includes(audience)) return undefined;
    if (typeof exp !== 'number' || exp <= now || (nbf !== undefined && !(typeof nbf === 'number' && nbf <= now))) return undefined;
    // A service token has no user or email, which the contract's Identity requires.
    if (typeof user !== 'string' || typeof email !== 'string' || !user || !email) return undefined;
    return { user, email };
  }

  async #key(id: string): Promise<CryptoKey | undefined> {
    const age = Date.now() - this.#asked;
    if (age > this.#keepKeys || (!this.#keys.has(id) && age > this.#askAgain)) await this.#readKeys();
    return this.#keys.get(id);
  }

  async #readKeys(): Promise<void> {
    const response = await this.#fetch(`${this.#issuer}/cdn-cgi/access/certs`);
    if (!response.ok) throw new Error(`the keys of Access could not be read: ${response.status}`);
    const { keys } = await response.json() as { keys: (JsonWebKey & { kid: string })[] };
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const read = keys.map(async (key) => [key.kid, await crypto.subtle.importKey('jwk', key, algorithm, false, ['verify'])] as const);
    this.#keys = new Map(await Promise.all(read));
    this.#asked = Date.now();
  }

  #json(part: string | undefined): Record<string, unknown> | undefined {
    const bytes = this.#bytes(part);
    if (bytes === undefined) return undefined;
    try {
      const value = JSON.parse(new TextDecoder().decode(bytes));
      return typeof value === 'object' && value !== null ? value : undefined;
    } catch {
      return undefined;
    }
  }

  #bytes(part: string | undefined): Uint8Array<ArrayBuffer> | undefined {
    if (!part || !/^[\w-]+$/.test(part)) return undefined;
    try {
      return Uint8Array.from(atob(part.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
    } catch {
      return undefined;
    }
  }
}
