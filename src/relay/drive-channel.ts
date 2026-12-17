import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { DriveAccess } from './drive-access.ts';
import type { DriveAnswer } from './drive-answer.ts';
import type { DriveFiles } from './drive-files.ts';
import type { DriveSeal } from './drive-seal.ts';
import type { DriveSecrets } from './drive-secrets.ts';

/**
 * The channel `drive`, which the relay answers itself, as the user of the connection. The one exception to the rule
 * that the relay never looks at the state, decided by the owner on 2026-12-17 (docs/drive-channel.md). Only the
 * launcher sends to it: to connect Google Drive, and for the files of the user that it gives apps.
 * The state is one JSON line, a newline, and the bytes of a part of a file, if there are any.
 * Google's tokens never leave Cloudflare: the launcher only gets them sealed with a key that only the relay has.
 */
export class DriveChannel {
  readonly name = 'drive';
  readonly #secrets: DriveSecrets;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly #files: DriveFiles;
  readonly #seal: DriveSeal;
  readonly #tokens = 'https://oauth2.googleapis.com/token';
  readonly #consent = 'https://accounts.google.com/o/oauth2/v2/auth';
  /** Only the files that cf-infra makes. The email address says whose account it is. */
  readonly #scope = 'openid email https://www.googleapis.com/auth/drive.file';
  /** The launcher waits 10 seconds for every answer. */
  readonly #timeLimit = 8000;

  constructor(secrets: DriveSecrets, fetcher: (url: string, init: RequestInit) => Promise<Response>, files: DriveFiles, seal: DriveSeal) {
    this.#secrets = secrets;
    this.#fetch = fetcher;
    this.#files = files;
    this.#seal = seal;
  }

  /** `access` is what the connection has of Drive. */
  async answer(identity: Identity, access: DriveAccess | undefined, state: Uint8Array): Promise<DriveAnswer> {
    const end = state.indexOf(10);
    const line = this.#json(state.subarray(0, end === -1 ? state.length : end));
    const body = end === -1 ? new Uint8Array() : state.subarray(end + 1);
    if (line === undefined) return this.#say(400, 'the first line is not a JSON object');
    if (body.length > this.#files.part) return this.#say(413, 'a part has at most 4 MiB');
    const signal = AbortSignal.timeout(this.#timeLimit);
    try {
      if (line.start !== undefined) return this.#start(identity, line.start);
      if (line.connect !== undefined) return await this.#connect(identity, line.connect, signal);
      if (this.#files.has(line)) return await this.#use(identity, access, line, body, signal);
      return this.#say(400, 'not something that the channel drive does');
    } catch (error) {
      if ((error as Error).name === 'TimeoutError') return this.#say(504, 'Google did not answer in time');
      console.error(`drive: ${(error as Error).message}`);
      return this.#say(502, 'Google cannot be reached now');
    }
  }

  /** The address at Google where the user agrees. */
  #start({ email }: Identity, start: unknown): DriveAnswer {
    const state = (start as { state?: unknown })?.state;
    if (typeof state !== 'string' || state.length < 16 || state.length > 200) return this.#say(400, 'start needs a random value');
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
    return this.#say(200, { address: address.href });
  }

  /** Exchanges the code that Google gave the launcher. Only the relay can, because Google wants the client secret. */
  async #connect(identity: Identity, connect: unknown, signal: AbortSignal): Promise<DriveAnswer> {
    const code = (connect as { code?: unknown })?.code;
    if (typeof code !== 'string' || code.length === 0 || code.length > 2000) return this.#say(400, 'connect needs the code of Google');
    const response = await this.#token({ grant_type: 'authorization_code', code, redirect_uri: this.#secrets.DRIVE_RETURN }, signal);
    if (!response.ok) return this.#say(401, 'Google did not accept the code');
    const { access_token: token, refresh_token: refresh, expires_in: seconds, id_token: id } = await response.json() as Record<string, unknown>;
    if (typeof token !== 'string' || typeof refresh !== 'string' || typeof id !== 'string') return this.#say(401, 'Google gave no tokens');
    // Straight from Google over HTTPS, so its signature needs no check.
    const claims = this.#claims(id);
    if (claims.email_verified !== true || String(claims.email).toLowerCase() !== identity.email.toLowerCase()) {
      return this.#say(403, 'this Google account is not the one that signed in');
    }
    const sealed = await this.#seal.seal({ user: identity.user, refresh });
    return { answer: { status: 200, headers: [['content-type', 'text/plain; charset=utf-8']], body: new TextEncoder().encode(sealed) }, access: { sealed, ...this.#until(token, seconds) } };
  }

  /** With Google's token of the connection, renewed when it has to be. */
  async #use(identity: Identity, access: DriveAccess | undefined, line: Record<string, unknown>, body: Uint8Array, signal: AbortSignal): Promise<DriveAnswer> {
    if (access === undefined) return this.#say(401, 'Google Drive is not connected; connect it on the page of the launcher');
    const opened = await this.#seal.open(access.sealed);
    if (typeof opened?.user !== 'string' || typeof opened.refresh !== 'string') return { ...this.#say(401, 'connect Google Drive again on the page of the launcher'), access: null };
    if (opened.user !== identity.user) return this.#say(403, 'Google Drive was connected by someone else');
    let current = access;
    if (current.token === undefined || (current.until ?? 0) <= Date.now()) {
      const renewed = await this.#token({ grant_type: 'refresh_token', refresh_token: opened.refresh }, signal);
      if (renewed.status === 400 || renewed.status === 401) return { ...this.#say(401, 'Google no longer accepts it; connect Google Drive again on the page of the launcher'), access: null };
      if (!renewed.ok) return this.#say(503, `Google answered ${renewed.status}`);
      const { access_token: token, expires_in: seconds } = await renewed.json() as Record<string, unknown>;
      if (typeof token !== 'string') return this.#say(503, 'Google gave no token');
      current = { sealed: access.sealed, ...this.#until(token, seconds) };
    }
    const answer = await this.#files.answer(line, body, identity.user, current.token!, signal);
    return { answer, access: current === access ? undefined : current };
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
      return this.#json(Uint8Array.from(part, (character) => character.charCodeAt(0))) ?? {};
    } catch {
      return {};
    }
  }

  #json(bytes: Uint8Array): Record<string, unknown> | undefined {
    try {
      const value = JSON.parse(new TextDecoder().decode(bytes));
      return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  #say(status: number, value: string | object): DriveAnswer {
    return { answer: { status, headers: [['content-type', 'application/json']], body: new TextEncoder().encode(JSON.stringify(typeof value === 'string' ? { error: value } : value)) } };
  }
}
