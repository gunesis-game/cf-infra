import { generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/** Signs tokens as Cloudflare Access does, and publishes the keys. */
export class AccessSigner {
  readonly issuer = 'https://team.cloudflareaccess.com';
  /** The tags of the applications of the page and the channels. */
  readonly audience = 'page';
  readonly channels = 'channels';
  readonly #keys = new Map<string, { publicKey: KeyObject; privateKey: KeyObject }>();
  /** How often the keys were asked for. */
  asked = 0;
  broken = false;

  constructor() {
    this.addKey('k1');
  }

  addKey(id: string): void {
    this.#keys.set(id, generateKeyPairSync('rsa', { modulusLength: 2048 }));
  }

  readonly fetch = async (url: string): Promise<Response> => {
    if (url !== `${this.issuer}/cdn-cgi/access/certs`) throw new Error(`unexpected address: ${url}`);
    this.asked++;
    if (this.broken) return new Response('', { status: 500 });
    return Response.json({ keys: [...this.#keys].map(([kid, { publicKey }]) => ({ ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' })) });
  };

  token(claims: object = {}, header: object = {}): string {
    const now = Math.floor(Date.now() / 1000);
    const head = { alg: 'RS256', kid: 'k1', typ: 'JWT', ...header };
    const body = {
      aud: [this.audience], email: 'ann@example.test', exp: now + 60, iat: now, nbf: now, iss: this.issuer, type: 'app', sub: 'u1', country: 'US', ...claims,
    };
    const content = [head, body].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
    return `${content}.${sign('sha256', Buffer.from(content), this.#keys.get(head.kid)!.privateKey).toString('base64url')}`;
  }
}
