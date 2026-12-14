import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { TestContext } from 'node:test';
import { AccessTokens } from '../../src/worker/access-tokens.ts';
import { AccessSigner } from '../access-signer.ts';
import { FakeRegistry } from '../fake-registry.ts';
import { FakeRelay } from '../fake-relay.ts';
import type { FakeSocket } from '../fake-socket.ts';
import { WebSocketPipe } from './web-socket-pipe.ts';

type Answer = [status: number, headers: Record<string, string>, content: string | Buffer];

/** The page with Cloudflare Access in front of it, as far as the launcher can see. The connections to the relay go through our real Worker. */
export class FakePage {
  readonly origin: string;
  files = new Map<string, string | Buffer>();
  /** Where delivery gets the packages from. */
  readonly registry = new FakeRegistry();
  /** Who signs in. */
  user = { user: 'u1', email: 'ann@example.test' };
  readonly relay = new FakeRelay();
  /** Whether the policy still allows the user. */
  allowed = true;
  /** How long an access token lasts, in seconds. The launcher renews it a minute early. */
  lifetime = 900;
  readonly requests: string[] = [];
  readonly #signer = new AccessSigner();
  readonly #worker = this.relay.worker(new AccessTokens(this.#signer.issuer, this.#signer.fetch));
  readonly #connections = new Set<Duplex>();
  readonly #tokens = new Map<string, FakePage['user']>();
  readonly #codes = new Map<string, { challenge: string; redirect: string }>();
  readonly #refresh = new Map<string, FakePage['user']>();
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
    server.on('upgrade', (request, connection) => {
      page.#connections.add(connection);
      connection.on('close', () => page.#connections.delete(connection));
      void page.#upgrade(request.url!, request.headers as Record<string, string>, connection);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      server.close();
      server.closeAllConnections();
      page.dropConnections();
    });
    page = new FakePage(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    return page;
  }

  /** Sends to a channel as a program on the internet does, which has no launcher. */
  async post(channel: string, body: string, user = this.user): Promise<Response> {
    const token = this.#signer.token({ aud: [this.#signer.channels], sub: user.user, email: user.email });
    return this.#worker.fetch(new Request(`${this.origin}/channels/${channel}`, { method: 'POST', headers: { 'cf-access-jwt-assertion': token, 'content-type': 'text/plain' }, body }));
  }

  /** Ends the connections to the relay without a word, as when the network fails. */
  dropConnections(): void {
    for (const connection of this.#connections) connection.destroy();
  }

  async #upgrade(path: string, given: Record<string, string>, connection: Duplex): Promise<void> {
    this.requests.push(`UPGRADE ${path}`);
    const { authorization, ...headers } = given;
    const user = this.#tokens.get(authorization?.replace('Bearer ', '') ?? '');
    if (user !== undefined) headers['cf-access-jwt-assertion'] = this.#signer.token({ sub: user.user, email: user.email });
    const { status, socket } = await this.#worker.fetch(new Request(`${this.origin}${path}`, { headers })) as Response & { socket: FakeSocket };
    if (status !== 101) return void connection.end(`HTTP/1.1 ${status} Refused\r\ncontent-length: 0\r\n\r\n`);
    new WebSocketPipe(connection, given['sec-websocket-key'], socket, (message) => void this.relay.receive(socket, message), () => this.relay.closed(socket));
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
    const user = this.#tokens.get(authorization?.replace('Bearer ', '') ?? '');
    if (user === undefined) return this.#json({ error: 'invalid_token' }, 401);
    // What the Worker behind the page answers.
    if (url.pathname === '/identity') return this.#json(user);
    // Cloudflare redirects to the one way in which it writes an address.
    const path = url.pathname.split('/').map(decodeURIComponent).join('/');
    const written = path.split('/').map(encodeURIComponent).join('/');
    const file = this.files.get(path);
    if (file !== undefined && written !== url.pathname) return [307, { location: written }, ''];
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
      ? this.#refresh.has(form.get('refresh_token') ?? '')
      : code?.challenge === challenge && code.redirect === form.get('redirect_uri');
    if (!good || !this.allowed || form.get('client_id') !== 'launcher') return this.#json({ error: 'invalid_grant' }, 400);
    this.#codes.delete(form.get('code') ?? '');
    const user = this.#refresh.get(form.get('refresh_token') ?? '') ?? this.user;
    const token = `oauth:${++this.#count}`;
    this.#tokens.set(token, user);
    // Each renewal token works once.
    this.#refresh.delete(form.get('refresh_token') ?? '');
    const next = `refresh-${this.#count}`;
    this.#refresh.set(next, user);
    return this.#json({ access_token: token, refresh_token: next, expires_in: this.lifetime });
  }

  #json(value: object, status = 200): Answer {
    return [status, { 'content-type': 'application/json' }, JSON.stringify(value)];
  }
}
