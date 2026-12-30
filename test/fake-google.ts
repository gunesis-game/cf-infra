import { FakeDrive } from './fake-drive.ts';

/** Google's sign-in, token address and Drive API, as far as the relay and the browser see them. */
export class FakeGoogle {
  readonly secrets = { GOOGLE_DRIVE_CLIENT_ID: 'drive-client', GOOGLE_DRIVE_CLIENT_SECRET: 'drive-secret', DRIVE_SEAL_KEY: btoa('k'.repeat(32)), DRIVE_RETURN: 'http://127.0.0.1:4100/drive-connected' };
  /** The account that the user agrees with. Undefined is the one that Google was asked for. */
  account: string | undefined;
  /** Whether the user says no. */
  refuse = false;
  /** The Drive of the first account that connects it. */
  readonly files = new FakeDrive();
  readonly #drives = new Map<string, FakeDrive>();
  /** What every Drive answers instead. */
  drive: ((request: Request) => Response | Promise<Response>) | undefined;
  /** The requests to the Drive API, without the token. */
  readonly requests: { method: string; url: string; type: string | null; body: string }[] = [];
  /** How often a token was renewed. */
  renewals = 0;
  readonly #codes = new Map<string, string>();
  readonly #refresh = new Map<string, string>();
  readonly #access = new Map<string, string>();
  #count = 0;

  /** What Google does when the browser opens the address of the consent: it goes back with a code. */
  consent(address: URL): string {
    const { client_id: client, redirect_uri: back, state, login_hint: hint, scope } = Object.fromEntries(address.searchParams);
    if (client !== this.secrets.GOOGLE_DRIVE_CLIENT_ID || back !== this.secrets.DRIVE_RETURN || !scope.includes('drive.file')) throw new Error('not our client');
    if (this.refuse) return `${back}?${new URLSearchParams({ error: 'access_denied', state })}`;
    const code = `g-code-${++this.#count}`;
    this.#codes.set(code, this.account ?? hint);
    return `${back}?${new URLSearchParams({ code, state })}`;
  }

  /** The Drive of an account. */
  of(email: string): FakeDrive {
    const drive = this.#drives.get(email) ?? (this.#drives.size === 0 ? this.files : new FakeDrive());
    this.#drives.set(email, drive);
    return drive;
  }

  /** Takes the permission back, as the user can in their account. */
  revoke(): void {
    this.#refresh.clear();
    this.#access.clear();
  }

  /** Lets the access tokens end, so that the relay has to renew them. */
  expire(): void {
    this.#access.clear();
  }

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const request = new Request(url, init);
    if (url === 'https://oauth2.googleapis.com/token') return this.#token(new URLSearchParams(await request.text()));
    if (!url.startsWith('https://www.googleapis.com/')) throw new Error(`the relay may not call ${url}`);
    const email = this.#access.get(request.headers.get('authorization')?.replace('Bearer ', '') ?? '');
    if (email === undefined) return Response.json({ error: 'invalid' }, { status: 401 });
    this.requests.push({ method: request.method, url, type: request.headers.get('content-type'), body: await request.clone().text() });
    return (this.drive ?? this.of(email).handle)(request);
  };

  #token(form: URLSearchParams): Response {
    if (form.get('client_id') !== this.secrets.GOOGLE_DRIVE_CLIENT_ID || form.get('client_secret') !== this.secrets.GOOGLE_DRIVE_CLIENT_SECRET) {
      return Response.json({ error: 'invalid_request', error_description: 'client_secret is missing.' }, { status: 400 });
    }
    let email: string | undefined;
    if (form.get('grant_type') === 'authorization_code') {
      email = form.get('redirect_uri') === this.secrets.DRIVE_RETURN ? this.#codes.get(form.get('code') ?? '') : undefined;
      this.#codes.delete(form.get('code') ?? '');
    } else {
      email = this.#refresh.get(form.get('refresh_token') ?? '');
      if (email !== undefined) this.renewals++;
    }
    if (email === undefined) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const token = `g-access-${++this.#count}`;
    this.#access.set(token, email);
    this.of(email);
    if (form.get('grant_type') === 'refresh_token') return Response.json({ access_token: token, expires_in: 3599 });
    const refresh = `g-refresh-${++this.#count}`;
    this.#refresh.set(refresh, email);
    const claims = btoa(JSON.stringify({ email, email_verified: true })).replace(/=+$/, '');
    return Response.json({ access_token: token, refresh_token: refresh, expires_in: 3599, id_token: `e30.${claims}.x` });
  }
}
