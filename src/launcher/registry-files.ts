import type { RegistryRelease } from './registry-release.ts';
import type { SignIn } from './sign-in.ts';
import { createHash } from 'node:crypto';

/** Reads only authenticated registry catalogue and hash-addressed lockfiles. */
export class RegistryFiles {
  readonly #signIn: Pick<SignIn, 'registryToken'>;
  readonly #fetch: typeof fetch;

  constructor(signIn: Pick<SignIn, 'registryToken'>, fetcher: typeof fetch = fetch) {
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

  async launcher(currentHash?: string): Promise<{ version: string; integrity: string; bytes: Buffer; hash: string } | undefined> {
    const descriptor = JSON.parse((await this.#get('/launcher.json')).toString('utf8'));
    const { name, version, integrity, tarball } = descriptor;
    if (name !== '@gunesis-game/cf-infra-launcher' || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
        typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity) || typeof tarball !== 'string') throw new Error('Invalid launcher descriptor');
    const prefix = 'https://packages.gunesis.net/tarballs/@gunesis-game/cf-infra-launcher/' + version + '-';
    if (!tarball.startsWith(prefix) || !/^[a-f0-9]{64}\.tgz$/.test(tarball.slice(prefix.length))) throw new Error('Invalid launcher archive URL');
    const hash = tarball.slice(prefix.length, -4);
    if (hash === currentHash) return undefined;
    const bytes = await this.#get(tarball.slice('https://packages.gunesis.net'.length), 5 * 1024 * 1024);
    if (createHash('sha256').update(bytes).digest('hex') !== hash || 'sha512-' + createHash('sha512').update(bytes).digest('base64') !== integrity) throw new Error('Launcher archive integrity mismatch');
    return { version, integrity, bytes, hash };
  }

  async #get(path: string, limit = 1024 * 1024): Promise<Buffer> {
    const response = await this.#fetch('https://packages.gunesis.net' + path, {
      headers: { authorization: 'Bearer ' + await this.#signIn.registryToken() },
      redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok || !response.body) throw new Error('Registry answered ' + response.status);
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.length;
      if (size > limit) throw new Error('Registry file exceeds size limit');
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
}
