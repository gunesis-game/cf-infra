import { createHash, randomBytes } from 'node:crypto';
import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { HomeFolder } from './home-folder.ts';

/** Signs the user in with the Managed OAuth of Cloudflare Access, and finds out who the user is. */
export class SignIn {
  readonly #page: string;
  readonly #redirect: string;
  readonly #home: HomeFolder;
  readonly #file: string;
  readonly #identityPath: string | undefined;
  #kept: { client: string; endpoint: string; refresh: string } | undefined;
  #started: { client: string; endpoint: string; state: string; verifier: string } | undefined;
  #current: { token: string; until: number; identity?: Identity } | undefined;
  #renewing: Promise<boolean> | undefined;

  /** Takes the origin of the page, and the address on this computer that the browser returns to. */
  constructor(page: string, redirect: string, home: HomeFolder, resource: 'page' | 'registry' = 'page') {
    if (resource === 'registry' && page !== 'https://packages.gunesis.net') throw new Error('Unexpected registry origin');
    if (resource === 'registry' && redirect !== 'http://127.0.0.1:4100/registry-signed-in') throw new Error('Unexpected registry callback');
    this.#file = resource === 'page' ? 'sign-in.json' : 'registry-sign-in.json';
    this.#identityPath = resource === 'page' ? '/identity' : undefined;
    this.#page = page;
    this.#redirect = redirect;
    this.#home = home;
    const kept = home.read(this.#file);
    this.#kept = kept === undefined ? undefined : JSON.parse(kept);
  }

  /** Who is signed in, or undefined if nobody is. Throws an error if that cannot be found out now. */
  async identity(): Promise<Identity | undefined> {
    if (this.#identityPath === undefined) throw new Error('Registry sign-in does not establish app identity');
    return await this.#ready() ? this.#current!.identity : undefined;
  }

  async signedIn(): Promise<boolean> {
    return this.#ready();
  }

  async registryToken(): Promise<string> {
    if (this.#identityPath !== undefined) throw new Error('A registry sign-in is required');
    return this.token();
  }

  async token(): Promise<string> {
    if (!await this.#ready()) throw new Error('nobody is signed in');
    return this.#current!.token;
  }

  /** Returns the address where the user signs in. */
  async start(): Promise<string> {
    const metadata = await this.#json(await fetch(this.#url('/.well-known/oauth-authorization-server'), this.#options()));
    const [authorization, endpoint, registration] = ['authorization_endpoint', 'token_endpoint', 'registration_endpoint'].map((name) => this.#safe(metadata[name], name));
    const registered = await this.#json(await fetch(registration, this.#options({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'cf-infra launcher',
        redirect_uris: [this.#redirect],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    })));
    if (typeof registered.client_id !== 'string') throw new Error('the sign-in did not accept the launcher');
    const [state, verifier] = [randomBytes(32).toString('base64url'), randomBytes(32).toString('base64url')];
    this.#started = { client: registered.client_id, endpoint, state, verifier };
    const address = new URL(authorization);
    for (const [name, value] of Object.entries({
      response_type: 'code',
      client_id: registered.client_id,
      redirect_uri: this.#redirect,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: this.#page,
    })) address.searchParams.set(name, value);
    return address.href;
  }

  /** Takes what the browser brought back. */
  async finish(answer: URLSearchParams): Promise<void> {
    const started = this.#started;
    if (started === undefined || answer.get('state') !== started.state) throw new Error('this sign-in was not started here, or is an old one');
    this.#started = undefined;
    const code = answer.get('code');
    if (!code) throw new Error(`the sign-in was refused: ${answer.get('error_description') ?? answer.get('error') ?? 'no reason given'}`);
    const response = await this.#ask(started.endpoint, {
      grant_type: 'authorization_code', code, client_id: started.client, redirect_uri: this.#redirect, code_verifier: started.verifier,
    });
    await this.#accept(await this.#json(response), started);
  }

  async #ready(): Promise<boolean> {
    if (this.#current !== undefined && this.#current.until > Date.now()) return true;
    // Only once, because a renewal token can stop working when it is used.
    this.#renewing ??= this.#renew().finally(() => this.#renewing = undefined);
    return this.#renewing;
  }

  /** Access checks the policy again here, so this fails for someone who was removed from the list. */
  async #renew(): Promise<boolean> {
    const kept = this.#kept;
    this.#current = undefined;
    if (kept === undefined) return false;
    const response = await this.#ask(kept.endpoint, { grant_type: 'refresh_token', refresh_token: kept.refresh, client_id: kept.client });
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      // Unless the user signed in again in the meantime.
      if (this.#kept === kept) {
        this.#kept = undefined;
        this.#home.remove(this.#file);
      }
      return this.#current !== undefined;
    }
    await this.#accept(await this.#json(response), kept);
    return true;
  }

  async #accept(answer: any, { client, endpoint, refresh }: { client: string; endpoint: string; refresh?: string }): Promise<void> {
    const { access_token: token, refresh_token: next = refresh, expires_in: seconds = 900 } = answer;
    if (typeof token !== 'string') throw new Error('the sign-in gave no token');
    // Saved first, because the previous one may not work any more.
    if (typeof next === 'string') {
      this.#kept = { client, endpoint, refresh: next };
      this.#home.write(this.#file, JSON.stringify(this.#kept));
    }
    // Only Cloudflare can read the token. The Worker behind the page answers who it belongs to.
    let identity: Identity | undefined;
    if (this.#identityPath !== undefined) {
      const { user, email } = await this.#json(await fetch(this.#url(this.#identityPath), this.#options({ headers: { authorization: `Bearer ${token}` } })));
      if (typeof user !== 'string' || typeof email !== 'string' || !user || !email) throw new Error('the page did not say who is signed in');
      identity = Object.freeze({ user, email });
    }
    // Renewed a minute early, so that a request does not arrive with a token that just ended.
    this.#current = { token, until: Date.now() + Math.max(Number(seconds) - 60, 0) * 1000, identity };
  }

  #ask(endpoint: string, values: Record<string, string>): Promise<Response> {
    return fetch(this.#safe(endpoint, 'token endpoint'), this.#options({ method: 'POST', body: new URLSearchParams({ ...values, resource: this.#page }) }));
  }

  async #json(response: Response): Promise<any> {
    if (!response.ok) throw new Error(`${new URL(response.url).host} answered ${response.status}`);
    return response.json();
  }

  /** Pin registry discovery and saved refresh endpoints to the protected resource. */
  #safe(address: unknown, name: string): string {
    const url = URL.parse(String(address));
    if (url === null || url.username || url.password || url.hash || (this.#identityPath === undefined && url.protocol !== 'https:') ||
        (url.origin !== this.#page && (this.#identityPath === undefined || url.protocol !== 'https:'))) throw new Error(`the page has no safe ${name}`);
    return url.href;
  }

  #url(path: string): string {
    return new URL(path, this.#page).href;
  }

  #options(options: RequestInit = {}): RequestInit {
    return { redirect: 'error', signal: AbortSignal.timeout(30_000), ...options };
  }
}
