import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

type Answer = [status: number, headers: Record<string, string>, content: string];

/** The page with Cloudflare Access in front of it, as far as the launcher can see. Signs everyone in as the same user. */
export class FakePage {
  readonly origin: string;
  files = new Map<string, string>();
  /** Whether the policy still allows the user. */
  allowed = true;
  /** How long an access token lasts, in seconds. The launcher renews it a minute early. */
  lifetime = 900;
  readonly requests: string[] = [];
  readonly #tokens = new Set<string>();
  readonly #codes = new Map<string, { challenge: string; redirect: string }>();
  #refresh = 'none';
  #count = 0;

  constructor(origin: string) {
    this.origin = origin;
  }

  static async start(t: TestContext): Promise<FakePage> {
    let page: FakePage;
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const part of request) body += part;
      const [status, headers, content] = page.#answer(request.method!, new URL(request.url!, page.origin), request.headers.authorization, body);
      response.writeHead(status, headers).end(content);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    page = new FakePage(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    return page;
  }

  #answer(method: string, url: URL, authorization: string | undefined, body: string): Answer {
    this.requests.push(`${method} ${url.pathname}`);
    const form = new URLSearchParams(body);
    switch (url.pathname) {
      case '/.well-known/oauth-authorization-server': return this.#json({
        authorization_endpoint: `${this.origin}/authorize`, token_endpoint: `${this.origin}/token`, registration_endpoint: `${this.origin}/register`,
      });
      case '/register': return this.#json({ client_id: 'launcher', redirect_uris: JSON.parse(body).redirect_uris }, 201);
      case '/authorize': return this.#authorize(Object.fromEntries(url.searchParams));
      case '/token': return this.#token(form);
    }
    if (!this.#tokens.has(authorization?.replace('Bearer ', '') ?? '')) return this.#json({ error: 'invalid_token' }, 401);
    // What the Worker behind the page answers.
    if (url.pathname === '/identity') return this.#json({ user: 'u1', email: 'ann@example.test' });
    const file = this.files.get(url.pathname);
    return file === undefined ? [404, {}, ''] : [200, {}, file];
  }

  #authorize({ redirect_uri: redirect, state, code_challenge: challenge, resource }: Record<string, string>): Answer {
    if (resource !== this.origin) return this.#json({ error: 'invalid_target' }, 400);
    const code = `code-${++this.#count}`;
    this.#codes.set(code, { challenge, redirect });
    return [302, { location: `${redirect}?${new URLSearchParams(this.allowed ? { code, state } : { error: 'access_denied', state })}` }, ''];
  }

  #token(form: URLSearchParams): Answer {
    const code = this.#codes.get(form.get('code') ?? '');
    const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    const good = form.get('grant_type') === 'refresh_token'
      ? form.get('refresh_token') === this.#refresh
      : code?.challenge === challenge && code.redirect === form.get('redirect_uri');
    if (!good || !this.allowed || form.get('client_id') !== 'launcher') return this.#json({ error: 'invalid_grant' }, 400);
    this.#codes.delete(form.get('code') ?? '');
    const token = `oauth:${++this.#count}`;
    this.#tokens.add(token);
    // Each renewal token works once.
    this.#refresh = `refresh-${this.#count}`;
    return this.#json({ access_token: token, refresh_token: this.#refresh, expires_in: this.lifetime });
  }

  #json(value: object, status = 200): Answer {
    return [status, { 'content-type': 'application/json' }, JSON.stringify(value)];
  }
}
