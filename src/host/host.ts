import type { Bootstrap } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/bootstrap.ts';
import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { Mount } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/mount.ts';
import type { HostContext } from './host-context.ts';
import type { HostEnv } from './host-env.ts';
import { NamespaceStore } from './namespace-store.ts';
import { RequestLogger } from './request-logger.ts';

/** The Cloudflare side of the contract: turns a Worker request into a call to the app's Bootstrap. */
export class Host {
  readonly #exports: Record<string, new () => Bootstrap>;
  readonly #mount: Mount;
  readonly #path: string;
  #app: Bootstrap | undefined;

  /** Takes the app's module; the contract guarantees that its only export is the Bootstrap class. */
  constructor(exports: Record<string, new () => Bootstrap>, mount: Mount) {
    this.#exports = exports;
    this.#mount = mount;
    this.#path = mount.pathUrl.pathname;
  }

  async fetch(request: Request, env: HostEnv, context: HostContext): Promise<Response> {
    const logger = new RequestLogger();
    try {
      const identity = await this.#identity(context);
      if (identity === undefined) return new Response('Forbidden', { status: 403 });
      if (!new URL(request.url).pathname.startsWith(this.#path)) return new Response('Not Found', { status: 404 });
      this.#app ??= this.#create();
      const response = await this.#app.handle({
        request: this.#withoutToken(request),
        mount: this.#mount,
        identity,
        kv: new NamespaceStore(env.KV),
        logger,
      });
      if (!(response instanceof Response)) throw new TypeError('handle() did not return a Response');
      return response;
    } catch (error) {
      logger.error.enqueue(error instanceof Error ? error : new Error(String(error)));
      return new Response('Internal Server Error', { status: 500 });
    }
  }

  /** Only set when Cloudflare Access authenticated the request, so anything else is refused. */
  async #identity(context: HostContext): Promise<Identity | undefined> {
    const claims = await context.access?.getIdentity();
    const { user_uuid: user, email } = claims ?? {};
    // A service token has no user or email, which the contract's Identity requires.
    if (typeof user !== 'string' || typeof email !== 'string' || !user || !email) return undefined;
    return Object.freeze({ user, email });
  }

  /** One instance per isolate, created on the first request so that a failing constructor is logged. */
  #create(): Bootstrap {
    const [App] = Object.values(this.#exports);
    return new App();
  }

  /** The app gets the verified identity, never the token that proves it. */
  #withoutToken(request: Request): Request {
    const headers = new Headers(request.headers);
    headers.delete('cf-access-jwt-assertion');
    const cookies = (headers.get('cookie') ?? '').split(';').map((cookie) => cookie.trim());
    const kept = cookies.filter((cookie) => cookie && !/^CF_(?:Authorization|AppSession)=/i.test(cookie));
    if (kept.length > 0) headers.set('cookie', kept.join('; '));
    else headers.delete('cookie');
    return new Request(request, { headers });
  }
}
