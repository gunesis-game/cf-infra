import type { Release } from './release.ts';

/** Conservatively relocates explicit pnpm tarball URLs, without resolving versions or parsing general YAML.
 * Unsupported lockfile shapes fail closed. A native frozen installation must still verify the result.
 */
export class PortableLockfile {
  convert(source: string, approved: readonly Release[]): string {
    if (Buffer.byteLength(source) > 1024 * 1024 || !/^lockfileVersion: ['"]9\.0['"]\r?$/m.test(source)) throw new Error('Unsupported pnpm lockfile');
    const versions = new Map(approved.map(r => [r.name + '@' + r.version, r]));
    let current: Release | undefined;
    let packages = false;
    const seen = new Set<string>();
    const lines = source.split('\n').map(line => {
      if (/^[^\s]/.test(line)) { packages = line.trim() === 'packages:'; current = undefined; }
      if (packages && /^  \S/.test(line)) {
        const key = /^  ['"]?(@gunesis-game\/[a-z0-9][a-z0-9._-]*@[^'"\s:]+)['"]?:\s*$/.exec(line)?.[1];
        current = key ? versions.get(key) : undefined;
        if (key && !current) throw new Error('Unapproved scoped lockfile release: ' + key);
      }
      if (!packages || !current) {
        if (line.includes('npm.pkg.github.com')) throw new Error('Unexpected upstream URL in lockfile');
        return line;
      }
      if (!/^    resolution:/.test(line)) {
        if (line.includes('npm.pkg.github.com')) throw new Error('Unsupported upstream resolution');
        return line;
      }
      const match = /^    resolution: \{integrity: (sha512-[A-Za-z0-9+/=]+), tarball: (https:\/\/npm\.pkg\.github\.com\/[^\s,}]+)\}\s*$/.exec(line);
      if (!match || match[1] !== current.integrity) throw new Error('Unsupported or mismatched scoped resolution');
      const url = new URL(match[2]);
      if (url.username || url.password || url.search || url.hash) throw new Error('Unexpected upstream tarball URL');
      seen.add(current.name + '@' + current.version);
      return '    resolution: {integrity: ' + current.integrity + ', tarball: https://packages.gunesis.net/tarballs/' + current.name + '/' + current.version + '.tgz}';
    });
    if (!seen.size) throw new Error('No approved scoped resolutions');
    return lines.join('\n');
  }
}
