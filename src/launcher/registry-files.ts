import type { RegistryRelease } from './registry-release.ts';
import type { SignIn } from './sign-in.ts';
import { createHash } from 'node:crypto';

/** Reads only authenticated registry catalogue and hash-addressed lockfiles. */
export class RegistryFiles {
  readonly #signIn: Pick<SignIn, 'token'>;
  readonly #fetch: typeof fetch;

  constructor(signIn: Pick<SignIn, 'token'>, fetcher: typeof fetch = fetch) {
    this.#signIn = signIn;
    this.#fetch = fetcher;
  }

  async catalogue(): Promise<RegistryRelease[]> {
    const data: unknown = JSON.parse((await this.#get('/catalogue.json')).toString('utf8'));
    if (!Array.isArray(data) || data.length > 50) throw new Error('Invalid registry catalogue');
    const keys = new Set<string>();
    for (const release of data) {
      if (!release || typeof release !== 'object' ||
          typeof release.name !== 'string' || !/^@gunesis-game\/[a-z0-9][a-z0-9-]*$/.test(release.name) ||
          typeof release.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(release.version) ||
          typeof release.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(release.integrity) ||
          typeof release.entry !== 'string' || !release.entry || release.entry.split('/').some((part: string) => !/^[A-Za-z0-9_@.-]+$/.test(part) || /^\.+$/.test(part)) ||
          typeof release.lockSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(release.lockSha256) ||
          release.lockPath !== '/locks/' + release.lockSha256 + '.yaml') throw new Error('Invalid registry release');
      const key = release.name + '@' + release.version;
      if (keys.has(key)) throw new Error('Duplicate registry release');
      keys.add(key);
    }
    return data;
  }

  async lockfile(release: RegistryRelease): Promise<Buffer> {
    if (!/^[a-f0-9]{64}$/.test(release.lockSha256) || release.lockPath !== '/locks/' + release.lockSha256 + '.yaml') throw new Error('Invalid lockfile path');
    const bytes = await this.#get(release.lockPath);
    if (createHash('sha256').update(bytes).digest('hex') !== release.lockSha256) throw new Error('Registry lockfile integrity mismatch');
    return bytes;
  }

  async #get(path: string): Promise<Buffer> {
    const response = await this.#fetch('https://packages.gunesis.net' + path, {
      headers: { authorization: 'Bearer ' + await this.#signIn.token() },
      redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok || !response.body) throw new Error('Registry answered ' + response.status);
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.length;
      if (size > 1024 * 1024) throw new Error('Registry file exceeds size limit');
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
}
