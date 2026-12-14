import type { RegistryAssetPlan } from './registry-asset-plan.ts';
import type { SignIn } from './launcher/sign-in.ts';

/** Read-only check against an admitted, protected host. Use only a registry OAuth session. */
export class RegistryEdge {
  readonly #fetch: typeof fetch;
  readonly #session: Pick<SignIn, 'registryToken'>;

  constructor(session: Pick<SignIn, 'registryToken'>, fetcher: typeof fetch) {
    this.#session = session;
    this.#fetch = fetcher;
  }

  async verify(plan: Pick<RegistryAssetPlan, 'bytesAt'>, name: string): Promise<void> {
    if (!/^@gunesis-game\/[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error('Invalid registry probe name');
    const expected = plan.bytesAt('/' + name);
    if (!expected?.length || expected.length > 5 * 1024 * 1024) throw new Error('Missing planned package metadata');
    for (const separator of ['%2f', '%2F', '/']) {
      const url = 'https://packages.gunesis.net/' + name.replace('/', separator);
      const response = await this.#fetch(url, {
        signal: AbortSignal.timeout(30_000), redirect: 'error', credentials: 'omit',
        headers: { authorization: 'Bearer ' + await this.#session.registryToken() },
      });
      const cache = response.headers.get('cache-control')?.toLowerCase().split(',').map(value => value.trim()) ?? [];
      if (response.status !== 200 || !response.body || !cache.includes('private') || !cache.includes('no-store') ||
          cache.some(value => /^(public|s-maxage|immutable)\b/.test(value)) ||
          response.headers.get('x-content-type-options') !== 'nosniff' ||
          response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        await response.body?.cancel();
        throw new Error('Registry response lacks private JSON protections');
      }
      let offset = 0;
      for await (const chunk of response.body) {
        if (!expected.subarray(offset, offset + chunk.length).equals(chunk)) throw new Error('Registry metadata mismatch');
        offset += chunk.length;
      }
      if (offset !== expected.length) throw new Error('Truncated registry metadata');

      // Repeat after a successful request to catch a shared cache returning protected content.
      const denied = await this.#fetch(url, { credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(30_000) });
      await denied.body?.cancel();
      const location = URL.parse(denied.headers.get('location') ?? '');
      const login = denied.status === 302 && location?.protocol === 'https:' &&
        /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(location.host) && !location.username && !location.password &&
        location.pathname === '/cdn-cgi/access/login/packages.gunesis.net';
      if (!login && denied.status !== 401 && denied.status !== 403) throw new Error('Anonymous registry request was not denied');
    }
  }
}
