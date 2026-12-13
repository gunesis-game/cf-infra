import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Proves that a request comes from the browser of the user who started the launcher, and not from another website or
 * another user of the computer. Every host name has a cookie of its own, which lasts until the launcher stops.
 * If it restarts itself, the next one takes these over, so that the open tab goes on.
 */
export class BrowserKeys {
  readonly #cookie = 'cf-infra-launcher';
  readonly #secret: Buffer;
  readonly #tickets: Map<string, { host: string; until: number }>;
  readonly #lifetime = 5 * 60 * 1000;

  /** Takes what `handOver` of the launcher before this one returned, if that restarted itself. */
  constructor(before?: string) {
    const { secret, tickets } = before === undefined ? { secret: undefined, tickets: [] } : JSON.parse(before);
    this.#secret = secret === undefined ? randomBytes(32) : Buffer.from(secret, 'base64url');
    this.#tickets = new Map(tickets);
  }

  /** Everything that the next launcher needs to accept the same browser. A secret. */
  handOver(): string {
    return JSON.stringify({ secret: this.#secret.toString('base64url'), tickets: [...this.#tickets] });
  }

  /** A key that can be changed once for the cookie of that host. */
  ticket(host: string): string {
    const now = Date.now();
    for (const [key, { until }] of this.#tickets) if (until < now) this.#tickets.delete(key);
    const key = randomBytes(32).toString('base64url');
    this.#tickets.set(key, { host, until: now + this.#lifetime });
    return key;
  }

  /** Returns the header that sets the cookie, or undefined if the key is wrong, old or used. */
  redeem(host: string, key: string | null): string | undefined {
    const ticket = this.#tickets.get(key ?? '');
    if (ticket === undefined || ticket.host !== host || ticket.until < Date.now()) return undefined;
    this.#tickets.delete(key!);
    return `${this.#cookie}=${this.#value(host)}; Path=/; HttpOnly; SameSite=Lax`;
  }

  accepts(host: string, cookies: string | undefined): boolean {
    const expected = Buffer.from(this.#value(host));
    return this.#split(cookies).some((cookie) => {
      const value = Buffer.from(cookie.slice(cookie.indexOf('=') + 1));
      return this.#own(cookie) && value.length === expected.length && timingSafeEqual(value, expected);
    });
  }

  /** The cookies that the app may see. */
  without(cookies: string | undefined): string | undefined {
    return this.#split(cookies).filter((cookie) => !this.#own(cookie)).join('; ') || undefined;
  }

  #own(cookie: string): boolean {
    return cookie.startsWith(`${this.#cookie}=`);
  }

  #split(cookies = ''): string[] {
    return cookies.split(';').map((cookie) => cookie.trim()).filter(Boolean);
  }

  #value(host: string): string {
    return createHmac('sha256', this.#secret).update(host).digest('base64url');
  }
}
