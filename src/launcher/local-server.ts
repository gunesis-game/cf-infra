import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { BrowserKeys } from './browser-keys.ts';
import type { DriveConsent } from './drive/drive-consent.ts';
import type { InstalledApp } from './installed-app.ts';
import type { LauncherActions } from './launcher-actions.ts';
import type { LogFile } from './log-file.ts';
import type { ShownApp } from './shown-app.ts';
import type { SignIn } from './sign-in.ts';
import type { StartPage } from './start-page.ts';

/**
 * The web server on the user's computer. The launcher's own page is at `127.0.0.1`, because the sign-in returns there,
 * and every app has the host `<app>.localhost`, so that browsers keep the apps apart.
 */
export class LocalServer {
  readonly origin: string;
  readonly #port: number;
  readonly #host: string;
  readonly #keys: BrowserKeys;
  readonly #signIn: SignIn;
  readonly #drive: DriveConsent;
  readonly #page: StartPage;
  readonly #gracePeriod: number;
  readonly #log: LogFile;
  readonly #servers: Server[] = [];
  /** Whether the page has to check Google Drive when it is shown next. Also in a launcher that restarted itself, because the earlier one did not get to it. */
  #launched = true;
  /** Whether the user signed in since then. */
  #signedIn = false;
  readonly #enterPath = '/.cf-infra/enter';
  readonly #bodyLimit = 16 * 1024 * 1024;

  constructor(port: number, keys: BrowserKeys, signIn: SignIn, drive: DriveConsent, page: StartPage, gracePeriod: number, log: LogFile) {
    this.#port = port;
    this.#host = `127.0.0.1:${port}`;
    this.origin = `http://${this.#host}`;
    this.#keys = keys;
    this.#signIn = signIn;
    this.#drive = drive;
    this.#page = page;
    this.#gracePeriod = gracePeriod;
    this.#log = log;
  }

  async listen(actions: LauncherActions): Promise<void> {
    await this.#listen('127.0.0.1', actions);
    try {
      // Browsers can try this one first, so nobody else may have it.
      await this.#listen('::1', actions);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') throw error;
      // The computer has no IPv6.
    }
  }

  /** An address that works once, and gives the browser its cookie. */
  entry(): string {
    this.#launched = true;
    return `${this.origin}/enter?key=${this.#keys.ticket(this.#host)}`;
  }

  close(): void {
    for (const server of this.#servers) {
      server.close();
      server.closeAllConnections();
    }
  }

  #listen(address: string, actions: LauncherActions): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        this.#answer(request, response, actions).catch((error: Error) => {
          this.#log.line(`${request.method} ${request.headers.host}: ${error.stack}`);
          if (response.headersSent) response.destroy();
          else this.#message(response, 502, `Something went wrong: ${error.message}`, { href: `${this.origin}/`, label: 'Back to the apps' });
        });
      });
      server.on('error', reject);
      server.listen(this.#port, address, () => {
        this.#servers.push(server);
        resolve();
      });
    });
  }

  async #answer(request: IncomingMessage, response: ServerResponse, actions: LauncherActions): Promise<void> {
    const host = (request.headers.host ?? '').toLowerCase();
    // Another website can give its own host name this address, so only our names are answered.
    const url = URL.parse(request.url?.startsWith('/') ? `http://${host}${request.url}` : '');
    if (url === null || url.host !== host) return this.#message(response, 400, 'This address is not right.');
    if (host === this.#host) return this.#own(request, response, url, actions);
    const name = host.endsWith(`.localhost:${this.#port}`) ? host.slice(0, host.indexOf('.')) : '';
    const app = actions.processes.get(name);
    if (app === undefined || host !== `${name}.localhost:${this.#port}`) return this.#message(response, 404, 'There is no such app.', { href: `${this.origin}/`, label: 'All apps' });
    return this.#app(request, response, url, app.app, actions);
  }

  async #own(request: IncomingMessage, response: ServerResponse, url: URL, actions: LauncherActions): Promise<void> {
    if (url.pathname === '/enter') return this.#enter(response, url, '/');
    if (!this.#allowed(request, url)) return this.#message(response, 403, 'Run the script that starts the apps again, to open them in this browser.');
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /': return this.#start(response, actions);
      case 'GET /sign-in': return this.#redirect(response, await this.#signIn.start());
      case 'GET /signed-in':
        await this.#signIn.finish(url.searchParams);
        actions.update();
        this.#signedIn = true;
        return this.#redirect(response, '/');
      case 'GET /drive': return this.#redirect(response, await this.#drive.start());
      case 'GET /drive-connected':
        await this.#drive.finish(url.searchParams);
        return this.#redirect(response, '/');
      case 'GET /open': return this.#open(response, url, actions);
      case 'POST /update':
        actions.update();
        return this.#redirect(response, '/');
      case 'POST /restart':
        if (this.#asks(response, url, actions)) return;
        response.on('close', () => actions.restart());
        return this.#html(response, 200, this.#page.restarting());
      case 'POST /stop':
        if (this.#asks(response, url, actions)) return;
        response.on('close', () => actions.stop());
        return this.#message(response, 200, 'The apps are stopped. Run the script to start them again.');
      default: return this.#message(response, 404, 'There is nothing here.', { href: '/', label: 'All apps' });
    }
  }

  /** Asks the user before a stop that ends what an app is working on. Returns false if there is nothing to ask, or the user has answered. */
  #asks(response: ServerResponse, url: URL, { processes }: LauncherActions): boolean {
    const busy = [...processes].filter(([, process]) => process.busy).map(([name]) => name);
    if (busy.length === 0 || url.searchParams.has('anyway')) return false;
    this.#html(response, 200, this.#page.confirm(url.pathname as '/stop' | '/restart', busy, Math.round(this.#gracePeriod / 1000)));
    return true;
  }

  async #start(response: ServerResponse, { busy, outdated, problems, processes, waiting }: LauncherActions): Promise<void> {
    const identity = await this.#signIn.identity();
    if (identity === undefined) return this.#redirect(response, '/sign-in');
    // Not while it gets the apps: a launcher that then restarts itself would not know the user who comes back from Google.
    if ((this.#launched || this.#signedIn) && !busy) {
      const signedIn = this.#signedIn;
      this.#launched = this.#signedIn = false;
      const next = await this.#toDrive(signedIn);
      if (next !== '/') return this.#redirect(response, next);
    }
    const apps = [...processes.values()].map(({ app: { name, version }, busy }): ShownApp => {
      return { name, version, busy, ...(waiting.has(name) && { waits: waiting.get(name) === undefined ? 'removal' : 'update' }) };
    }).sort((a, b) => a.name < b.name ? -1 : 1);
    this.#html(response, 200, this.#page.show({ email: identity.email, drive: this.#drive.copy(identity.user) !== undefined, busy, outdated, apps, problems }));
  }

  /**
   * After a launch and after the sign-in, the tab goes on to Google if what the user agreed to there has ended. After the
   * sign-in also if Drive was never connected. The apps also work without it.
   */
  async #toDrive(signedIn: boolean): Promise<string> {
    try {
      const identity = await this.#signIn.identity();
      if (identity !== undefined && (await this.#drive.ended(identity.user) || (signedIn && this.#drive.copy(identity.user) === undefined))) return await this.#drive.start();
    } catch (error) {
      this.#log.line(`Google Drive cannot be checked or connected now: ${(error as Error).message}`);
    }
    return '/';
  }

  /** Gives the browser the cookie of an app, and goes to the app. */
  #open(response: ServerResponse, url: URL, { processes }: LauncherActions): void {
    const app = processes.get(url.searchParams.get('app') ?? '')?.app;
    if (app === undefined) return this.#message(response, 404, 'There is no such app.', { href: '/', label: 'All apps' });
    const address = new URL(app.pathUrl);
    const query = new URLSearchParams({ key: this.#keys.ticket(address.host), to: url.searchParams.get('to') ?? address.pathname });
    this.#redirect(response, `${address.origin}${this.#enterPath}?${query}`);
  }

  #enter(response: ServerResponse, url: URL, to: string): void {
    const cookie = this.#keys.redeem(url.host, url.searchParams.get('key'));
    if (cookie === undefined) return this.#message(response, 403, 'This link was used already, or is too old. Run the script that starts the apps again.');
    const target = URL.parse(to, url.origin);
    response.setHeader('set-cookie', cookie);
    this.#redirect(response, target?.origin === url.origin ? target.href : url.origin);
  }

  async #app(request: IncomingMessage, response: ServerResponse, url: URL, app: InstalledApp, { processes }: LauncherActions): Promise<void> {
    if (url.pathname === this.#enterPath) return this.#enter(response, url, url.searchParams.get('to') ?? '/');
    if (!this.#allowed(request, url)) {
      if (!this.#visit(request)) return this.#message(response, 403, 'Open the app from the list of apps.');
      // The launcher's own page knows whether this is the right browser.
      return this.#redirect(response, `${this.origin}/open?${new URLSearchParams({ app: app.name, to: `${url.pathname}${url.search}` })}`);
    }
    if (!url.pathname.startsWith(new URL(app.pathUrl).pathname)) return this.#message(response, 404, 'There is nothing here.');
    let identity: Identity | undefined;
    try {
      identity = await this.#signIn.identity();
    } catch (error) {
      this.#log.line(`cannot check who is signed in: ${(error as Error).message}`);
      return this.#message(response, 503, 'The sign-in cannot be checked now. Is this computer online?');
    }
    if (identity === undefined) {
      if (this.#visit(request)) return this.#redirect(response, `${this.origin}/`);
      return this.#message(response, 401, 'Sign in again.', { href: `${this.origin}/`, label: 'Sign in' });
    }
    const body = await this.#body(request);
    if (body === undefined) return this.#message(response, 413, 'This is too large.');
    const headers: [string, string][] = [];
    for (let index = 0; index < request.rawHeaders.length; index += 2) headers.push([request.rawHeaders[index], request.rawHeaders[index + 1]]);
    const cookies = this.#keys.without(request.headers.cookie);
    const method = request.method ?? 'GET';
    // Only now, because a new version can have taken its place since the request came.
    const process = processes.get(app.name);
    if (process === undefined) return this.#message(response, 404, 'There is no such app.', { href: `${this.origin}/`, label: 'All apps' });
    await process.handle({
      method,
      url: url.href,
      // The app does not see the cookie of the launcher.
      headers: [...headers.filter(([name]) => name.toLowerCase() !== 'cookie'), ...(cookies === undefined ? [] : [['cookie', cookies] as [string, string]])],
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      identity,
    }, response);
  }

  /** Whether the request is from the user's browser, and was made by the same host or by opening an address. */
  #allowed(request: IncomingMessage, url: URL): boolean {
    const site = request.headers['sec-fetch-site'];
    return this.#keys.accepts(url.host, request.headers.cookie) && (site === undefined || site === 'same-origin' || site === 'none' || this.#visit(request));
  }

  /** Whether the browser opens an address, as with a link. */
  #visit({ method, headers }: IncomingMessage): boolean {
    return method === 'GET' && headers['sec-fetch-mode'] === 'navigate' && headers['sec-fetch-dest'] === 'document';
  }

  /** Returns undefined if the body is too large. */
  async #body(request: IncomingMessage): Promise<Buffer | undefined> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of request) {
      size += part.length;
      // Read to the end anyway, because the browser would not show an answer that comes earlier.
      if (size <= this.#bodyLimit) parts.push(part);
      else parts.length = 0;
    }
    return size <= this.#bodyLimit ? Buffer.concat(parts) : undefined;
  }

  #redirect(response: ServerResponse, address: string): void {
    response.writeHead(303, { location: address, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end();
  }

  #message(response: ServerResponse, status: number, text: string, link?: { href: string; label: string }): void {
    this.#html(response, status, this.#page.message(text, link));
  }

  #html(response: ServerResponse, status: number, html: string): void {
    response.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'referrer-policy': 'no-referrer',
    }).end(html);
  }
}
