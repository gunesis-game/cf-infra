import { createHash } from 'node:crypto';
import { RegistryFiles } from './launcher/registry-files.ts';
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

  /** Validate the whole local fixture before reading any real credentials. */
  async verifyRelease(plan: Pick<RegistryAssetPlan, 'bytesAt'>, name: string): Promise<void> {
    const origin = 'https://packages.gunesis.net';
    const assets = new Map<string, Buffer>();
    const select = (path: string) => {
      if (assets.size >= 6) throw new Error('Fixture exceeds registry probe budget');
      const bytes = plan.bytesAt(path);
      if (!bytes?.length || bytes.length > 5 * 1024 * 1024) throw new Error('Invalid planned registry asset');
      assets.set(path, bytes);
      return bytes;
    };
    const files = new RegistryFiles({ registryToken: async () => 'fixture' }, async input => {
      const url = new URL(String(input));
      if (url.origin !== origin) throw new Error('Unexpected registry origin');
      return new Response(select(url.pathname));
    });
    const matches = (await files.catalogue()).filter(item => item.name === name);
    if (matches.length !== 1) throw new Error('Expected one active fixture release');
    const [release] = matches;
    await files.lockfile(release);
    await files.launcher();
    const path = '/tarballs/' + name + '/' + release.version + '.tgz';
    const archive = select(path);
    const metadata = select('/' + name);
    assets.delete('/' + name);
    const document = JSON.parse(metadata.toString('utf8'));
    const item = document?.versions?.[release.version];
    if (document?.name !== name || item?.name !== name || item.version !== release.version ||
        item.dist?.tarball !== origin + path || item.dist.integrity !== release.integrity ||
        'sha512-' + createHash('sha512').update(archive).digest('base64') !== release.integrity) {
      throw new Error('Fixture package disagrees with the catalogue');
    }
    await this.#metadata(name, metadata);
    for (const [asset, bytes] of assets) {
      const type = asset.endsWith('.tgz') ? 'application/octet-stream' : asset.endsWith('.yaml') ? 'application/yaml' : 'application/json';
      await this.#check(origin + asset, bytes, type);
    }
  }

  async verify(plan: Pick<RegistryAssetPlan, 'bytesAt'>, name: string): Promise<void> {
    if (!/^@gunesis-game\/[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error('Invalid registry probe name');
    const expected = plan.bytesAt('/' + name);
    if (!expected?.length || expected.length > 5 * 1024 * 1024) throw new Error('Missing planned package metadata');
    await this.#metadata(name, expected);
  }

  async #metadata(name: string, expected: Buffer): Promise<void> {
    for (const separator of ['%2f', '%2F', '/']) {
      await this.#check('https://packages.gunesis.net/' + name.replace('/', separator), expected, 'application/json');
    }
  }

  async #check(url: string, expected: Buffer, type: string): Promise<void> {
    const response = await this.#fetch(url, {
      signal: AbortSignal.timeout(30_000), redirect: 'error', credentials: 'omit',
      headers: { authorization: 'Bearer ' + await this.#session.registryToken() },
    });
    const cache = response.headers.get('cache-control')?.toLowerCase().split(',').map(value => value.trim()) ?? [];
    if (response.status !== 200 || !response.body || !cache.includes('private') || !cache.includes('no-store') ||
        cache.some(value => /^(public|s-maxage|immutable)\b/.test(value)) ||
        response.headers.get('x-content-type-options') !== 'nosniff' ||
        response.headers.get('content-type')?.split(';')[0] !== type) {
      await response.body?.cancel();
      throw new Error('Registry response lacks private asset protections');
    }
    let offset = 0;
    for await (const chunk of response.body) {
      if (!expected.subarray(offset, offset + chunk.length).equals(chunk)) throw new Error('Registry asset mismatch');
      offset += chunk.length;
    }
    if (offset !== expected.length) throw new Error('Truncated registry asset');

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
