import type { Release } from './release.ts';

/** Conservatively relocates explicit pnpm tarball URLs, without resolving versions or parsing general YAML.
 * Unsupported lockfile shapes fail closed. A native frozen installation must still verify the result.
 */
export class PortableLockfile {
  convert(source: string, approved: readonly Release[], root?: Release, onResolved?: (release: Release) => void): string {
    if (Buffer.byteLength(source) > 1024 * 1024 || !/^lockfileVersion: ['"]9\.0['"]\r?$/m.test(source)) throw new Error('Unsupported pnpm lockfile');
    const versions = new Map(approved.map(r => [r.name + '@' + r.version, r]));
    let current: Release | undefined;
    let packages = false;
    const seen = new Set<string>();
    const pending = new Set<string>();
    const lines = source.split('\n').map(line => {
      if (/^[^\s]/.test(line)) { packages = line.trim() === 'packages:'; current = undefined; }
      if (packages && /^  \S/.test(line)) {
        const key = /^  ['"]?(@gunesis-game\/[a-z0-9][a-z0-9._-]*@[^'"\s:]+)['"]?:\s*$/.exec(line)?.[1];
        current = key ? versions.get(key) : undefined;
        if (key && (seen.has(key) || pending.has(key))) throw new Error('Duplicate scoped lockfile package');
        if (key) pending.add(key);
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
      const key = current.name + '@' + current.version;
      if (!pending.delete(key)) throw new Error('Duplicate scoped resolution');
      seen.add(key);
      onResolved?.(current);
      return '    resolution: {integrity: ' + current.integrity + ', tarball: https://packages.gunesis.net/tarballs/' + current.name + '/' + current.version + '.tgz}';
    });
    if (pending.size) throw new Error('Missing scoped resolution');
    if (root) {
      const key = root.name + '@' + root.version;
      if (!seen.has(key) || versions.get(key)?.integrity !== root.integrity) throw new Error('Missing approved root resolution');
      const importer = source.replaceAll('\r\n', '\n').split('\nimporters:\n');
      const project = importer[1]?.split(/\n(?=\S)/)[0].trimEnd();
      const expected = [ '  .:', '    dependencies:', "      '" + root.name + "':", '        specifier: ' + root.version, '        version: ' + root.version ];
      const fields = project?.split('\n').filter(Boolean);
      if (importer.length !== 2 || !fields || fields.length !== expected.length ||
          !expected.every((field, index) => fields[index] === field || (index === 4 && fields[index].startsWith(field + '(') && fields[index].endsWith(')')))) {
        throw new Error('Lockfile importer differs from approved root');
      }
    }
    if (!seen.size) throw new Error('No approved scoped resolutions');
    return lines.join('\n');
  }
}
