import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { DriveCall } from './drive-call.ts';
import type { DriveConnection } from './drive-connection.ts';
import { DriveRefusal } from './drive-refusal.ts';
import type { DriveSeal } from './drive-seal.ts';
import type { DriveSecrets } from './drive-secrets.ts';

/**
 * Connects the Google Drive of a user, and makes calls to it as that user. Google's tokens never leave Cloudflare: the
 * launcher only gets them sealed with a key that only the relay has.
 */
export class DriveTokens {
  readonly #secrets: DriveSecrets;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly #seal: DriveSeal;
  readonly #tokens = 'https://oauth2.googleapis.com/token';
  readonly #consent = 'https://accounts.google.com/o/oauth2/v2/auth';
  /** Only the files that cf-infra makes. The email address says whose account it is. */
  readonly #scope = 'openid email https://www.googleapis.com/auth/drive.file';

  constructor(secrets: DriveSecrets, fetcher: (url: string, init: RequestInit) => Promise<Response>, seal: DriveSeal) {
    this.#secrets = secrets;
    this.#fetch = fetcher;
    this.#seal = seal;
  }

  /** The address at Google where the user agrees. `state` is a random text of the launcher. */
  start({ email }: Identity, state: string): string {
    const address = new URL(this.#consent);
    address.search = new URLSearchParams({
      client_id: this.#secrets.GOOGLE_DRIVE_CLIENT_ID,
      redirect_uri: this.#secrets.DRIVE_RETURN,
      response_type: 'code',
      scope: this.#scope,
      // A renewal token every time, also when the user agreed before.
      access_type: 'offline',
      prompt: 'consent',
      login_hint: email,
      state,
    }).toString();
    return address.href;
  }

  /** Exchanges the code that Google gave the launcher. Only the relay can, because Google wants the client secret. Returns the sealed copy. */
  async connect(connection: DriveConnection, code: string, signal: AbortSignal): Promise<string> {
    const { identity } = connection;
    const response = await this.#token({ grant_type: 'authorization_code', code, redirect_uri: this.#secrets.DRIVE_RETURN }, signal);
    if (!response.ok) throw new DriveRefusal(401, 'Google did not accept the code');
    const { access_token: token, refresh_token: refresh, expires_in: seconds, id_token: id } = await response.json() as Record<string, unknown>;
    if (typeof token !== 'string' || typeof refresh !== 'string' || typeof id !== 'string') throw new DriveRefusal(401, 'Google gave no tokens');
    // Straight from Google over HTTPS, so its signature needs no check.
    const claims = this.#claims(id);
    if (claims.email_verified !== true || String(claims.email).toLowerCase() !== identity.email.toLowerCase()) {
      throw new DriveRefusal(403, 'this Google account is not the one that signed in');
    }
    const sealed = await this.#seal.seal({ user: identity.user, refresh });
    connection.keep({ sealed, ...this.#until(token, seconds) });
    return sealed;
  }

  /** Returns what calls Google as the user of this connection. Renews Google's token when it has to be. */
  async call(connection: DriveConnection, signal: AbortSignal): Promise<DriveCall> {
    const { access, identity } = connection;
    if (access === undefined) throw new DriveRefusal(401, 'Google Drive is not connected; connect it on the page of the launcher');
    const opened = await this.#seal.open(access.sealed);
    if (typeof opened?.user !== 'string' || typeof opened.refresh !== 'string') return this.#ended(connection, 'connect Google Drive again on the page of the launcher');
    if (opened.user !== identity.user) throw new DriveRefusal(403, 'Google Drive was connected by someone else');
    let { token, until } = access;
    if (token === undefined || (until ?? 0) <= Date.now()) {
      const renewed = await this.#token({ grant_type: 'refresh_token', refresh_token: opened.refresh }, signal);
      if (renewed.status === 400 || renewed.status === 401) return this.#ended(connection, 'Google no longer accepts it; connect Google Drive again on the page of the launcher');
      if (!renewed.ok) throw new DriveRefusal(503, `Google answered ${renewed.status}`);
      const { access_token: next, expires_in: seconds } = await renewed.json() as Record<string, unknown>;
      if (typeof next !== 'string') throw new DriveRefusal(503, 'Google gave no token');
      ({ token, until } = this.#until(next, seconds));
      connection.keep({ sealed: access.sealed, token, until });
    }
    return (url, init = {}) => this.#fetch(url, {
      ...init,
      headers: { ...init.headers as Record<string, string>, authorization: `Bearer ${token}` },
      // Google answers 308 to a part of an upload, which is no redirect.
      redirect: 'manual',
      signal,
    });
  }

  #ended(connection: DriveConnection, message: string): never {
    connection.keep(undefined);
    throw new DriveRefusal(401, message);
  }

  #token(values: Record<string, string>, signal: AbortSignal): Promise<Response> {
    return this.#fetch(this.#tokens, {
      method: 'POST',
      body: new URLSearchParams({ ...values, client_id: this.#secrets.GOOGLE_DRIVE_CLIENT_ID, client_secret: this.#secrets.GOOGLE_DRIVE_CLIENT_SECRET }),
      redirect: 'manual',
      signal,
    });
  }

  /** Renewed a minute early, so that a request does not arrive with a token that just ended. */
  #until(token: string, seconds: unknown): { token: string; until: number } {
    return { token, until: Date.now() + Math.max(Number(seconds ?? 3600) - 60, 0) * 1000 };
  }

  /** What Google says in its ID token about the account. */
  #claims(id: string): Record<string, unknown> {
    try {
      const part = atob((id.split('.')[1] ?? '').replaceAll('-', '+').replaceAll('_', '/'));
      return Object(JSON.parse(new TextDecoder().decode(Uint8Array.from(part, (character) => character.charCodeAt(0)))));
    } catch {
      return {};
    }
  }
}
