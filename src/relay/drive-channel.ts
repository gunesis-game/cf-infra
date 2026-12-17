import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { DriveAccess } from './drive-access.ts';
import type { DriveAnswer } from './drive-answer.ts';
import type { DriveSecrets } from './drive-secrets.ts';

/**
 * The channel `drive`, which the relay answers itself, as the user of the connection. The one exception to the rule
 * that the relay never looks at the state, decided by the owner on 2026-12-17 (docs/drive-channel.md).
 * The state is one JSON line, a newline, and the bytes of the request, if there are any.
 * Google's tokens never leave Cloudflare: the launcher only gets them sealed with a key that only the relay has.
 */
export class DriveChannel {
  readonly name = 'drive';
  readonly #secrets: DriveSecrets;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly #api = 'https://www.googleapis.com';
  readonly #tokens = 'https://oauth2.googleapis.com/token';
  readonly #consent = 'https://accounts.google.com/o/oauth2/v2/auth';
  /** Only the files that the apps make, or that the user opens with them. The email address says whose account it is. */
  readonly #scope = 'openid email https://www.googleapis.com/auth/drive.file';
  readonly #paths = /^\/(upload\/)?drive\/v3\//;
  readonly #methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  /** The relay is one Durable Object for everyone, so a part of a file is kept small. */
  readonly #sizeLimit = 4 * 1024 * 1024;
  /** The launcher waits 10 seconds for every answer. */
  readonly #timeLimit = 8000;
  /** What an app gets of Google's headers: what an upload that can be continued needs. */
  readonly #headers = ['content-type', 'location', 'range', 'content-range'];
  #key: Promise<CryptoKey> | undefined;

  constructor(secrets: DriveSecrets, fetcher: (url: string, init: RequestInit) => Promise<Response>) {
    this.#secrets = secrets;
    this.#fetch = fetcher;
  }

  /** `access` is what the connection has of Drive. */
  async answer(identity: Identity, access: DriveAccess | undefined, state: Uint8Array): Promise<DriveAnswer> {
    const end = state.indexOf(10);
    const line = this.#json(state.subarray(0, end === -1 ? state.length : end));
    const body = end === -1 ? new Uint8Array() : state.subarray(end + 1);
    if (line === undefined) return this.#say(400, 'the first line is not a JSON object');
    if (body.length > this.#sizeLimit) return this.#say(413, 'more than 4 MiB; send bigger files in parts');
    try {
      if (line.start !== undefined) return this.#start(identity, line.start);
      if (line.connect !== undefined) return await this.#connect(identity, line.connect);
      return await this.#request(identity, access, line, body);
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
  async #connect(identity: Identity, connect: unknown): Promise<DriveAnswer> {
    const code = (connect as { code?: unknown })?.code;
    if (typeof code !== 'string' || code.length === 0 || code.length > 2000) return this.#say(400, 'connect needs the code of Google');
    const response = await this.#token({ grant_type: 'authorization_code', code, redirect_uri: this.#secrets.DRIVE_RETURN });
    if (!response.ok) return this.#say(401, 'Google did not accept the code');
    const { access_token: token, refresh_token: refresh, expires_in: seconds, id_token: id } = await response.json() as Record<string, unknown>;
    if (typeof token !== 'string' || typeof refresh !== 'string' || typeof id !== 'string') return this.#say(401, 'Google gave no tokens');
    // Straight from Google over HTTPS, so its signature needs no check.
    const claims = this.#json(this.#base64(id.split('.')[1] ?? '')) ?? {};
    if (claims.email_verified !== true || String(claims.email).toLowerCase() !== identity.email.toLowerCase()) {
      return this.#say(403, 'this Google account is not the one that signed in');
    }
    const sealed = await this.#seal({ user: identity.user, refresh });
    return { answer: this.#reply(200, 'text/plain; charset=utf-8', new TextEncoder().encode(sealed)), access: { sealed, ...this.#until(token, seconds) } };
  }

  async #request(identity: Identity, access: DriveAccess | undefined, line: Record<string, unknown>, body: Uint8Array): Promise<DriveAnswer> {
    const { method, path, query = {}, type, range, contentRange } = line;
    const url = typeof path === 'string' ? URL.parse(path, this.#api) : null;
    // The same path after the URL read it, so that `..` cannot go to another API.
    if (url === null || url.origin !== this.#api || url.pathname !== path || url.search !== '' || !this.#paths.test(path)) return this.#say(400, 'not a path of the Drive API');
    if (typeof method !== 'string' || !this.#methods.has(method)) return this.#say(400, 'not a method of the Drive API');
    if (typeof query !== 'object' || query === null || Object.values(query).some((value) => typeof value !== 'string')) return this.#say(400, 'the query has to be an object of texts');
    if ([type, range, contentRange].some((value) => value !== undefined && typeof value !== 'string')) return this.#say(400, 'type, range and contentRange are texts');
    for (const [name, value] of Object.entries(query as Record<string, string>)) url.searchParams.set(name, value);
    if (access === undefined) return this.#say(401, 'Google Drive is not connected; connect it on the page of the launcher');
    const opened = await this.#open(access.sealed);
    if (opened === undefined) return { ...this.#say(401, 'connect Google Drive again on the page of the launcher'), access: null };
    if (opened.user !== identity.user) return this.#say(403, 'Google Drive was connected by someone else');
    let current = access;
    if (current.token === undefined || (current.until ?? 0) <= Date.now()) {
      const renewed = await this.#token({ grant_type: 'refresh_token', refresh_token: opened.refresh });
      if (renewed.status === 400 || renewed.status === 401) return { ...this.#say(401, 'Google no longer accepts it; connect Google Drive again on the page of the launcher'), access: null };
      if (!renewed.ok) return this.#say(502, `Google answered ${renewed.status}`);
      const { access_token: token, expires_in: seconds } = await renewed.json() as Record<string, unknown>;
      if (typeof token !== 'string') return this.#say(502, 'Google gave no token');
      current = { sealed: access.sealed, ...this.#until(token, seconds) };
    }
    const headers = new Headers({ authorization: `Bearer ${current.token}` });
    if (type !== undefined) headers.set('content-type', type as string);
    if (range !== undefined) headers.set('range', range as string);
    if (contentRange !== undefined) headers.set('content-range', contentRange as string);
    const response = await this.#fetch(url.href, {
      method,
      headers,
      body: method === 'GET' || method === 'DELETE' ? undefined : body,
      // Google answers 308 to a part of an upload, which is no redirect.
      redirect: 'manual',
      signal: AbortSignal.timeout(this.#timeLimit),
    });
    const content = await this.#read(response);
    if (content === undefined) return { answer: this.#reply(502, 'application/json', this.#text({ error: 'Google answered with more than 4 MiB; ask for a range' })), access: current };
    const passed = this.#headers.flatMap((name) => response.headers.has(name) ? [[name, response.headers.get(name)!] as [string, string]] : []);
    return { answer: { status: response.status, headers: passed, body: content }, access: current === access ? undefined : current };
  }

  #token(values: Record<string, string>): Promise<Response> {
    return this.#fetch(this.#tokens, {
      method: 'POST',
      body: new URLSearchParams({ ...values, client_id: this.#secrets.GOOGLE_DRIVE_CLIENT_ID, client_secret: this.#secrets.GOOGLE_DRIVE_CLIENT_SECRET }),
      redirect: 'manual',
      signal: AbortSignal.timeout(this.#timeLimit),
    });
  }

  /** Renewed a minute early, so that a request does not arrive with a token that just ended. */
  #until(token: string, seconds: unknown): { token: string; until: number } {
    return { token, until: Date.now() + Math.max(Number(seconds ?? 3600) - 60, 0) * 1000 };
  }

  /** Undefined if it is larger than the limit. Stops reading there, because a file can be any size. */
  async #read(response: Response): Promise<Uint8Array | undefined> {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body ?? []) {
      size += part.length;
      if (size > this.#sizeLimit) {
        await response.body!.cancel().catch(() => {});
        return undefined;
      }
      parts.push(part);
    }
    const content = new Uint8Array(size);
    let start = 0;
    for (const part of parts) {
      content.set(part, start);
      start += part.length;
    }
    return content;
  }

  async #seal(value: { user: string; refresh: string }): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.#sealKey(), new TextEncoder().encode(JSON.stringify(value))));
    const all = new Uint8Array(iv.length + sealed.length);
    all.set(iv);
    all.set(sealed, iv.length);
    return btoa(String.fromCharCode(...all)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }

  /** Undefined if the relay did not seal it, or it was changed. */
  async #open(sealed: string): Promise<{ user: string; refresh: string } | undefined> {
    const all = this.#base64(sealed);
    if (all.length < 13) return undefined;
    try {
      const opened = this.#json(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12) }, await this.#sealKey(), all.subarray(12))));
      return typeof opened?.user === 'string' && typeof opened.refresh === 'string' ? { user: opened.user, refresh: opened.refresh } : undefined;
    } catch {
      return undefined;
    }
  }

  #sealKey(): Promise<CryptoKey> {
    this.#key ??= crypto.subtle.importKey('raw', this.#base64(this.#secrets.DRIVE_SEAL_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return this.#key;
  }

  /** Takes base64 and base64url. Empty if it is neither. */
  #base64(text: string): Uint8Array<ArrayBuffer> {
    try {
      return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
    } catch {
      return new Uint8Array();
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
    return { answer: this.#reply(status, 'application/json', this.#text(typeof value === 'string' ? { error: value } : value)) };
  }

  #reply(status: number, type: string, body: Uint8Array): DriveAnswer['answer'] {
    return { status, headers: [['content-type', type]], body };
  }

  #text(value: object): Uint8Array {
    return new TextEncoder().encode(JSON.stringify(value));
  }
}
