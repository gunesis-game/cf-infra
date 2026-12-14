import { RetainedLockfiles } from '../src/retained-lockfiles.ts';
import { RetainedReleases } from '../src/retained-releases.ts';
import { PortableLockfile } from '../src/portable-lockfile.ts';
import type { Release } from '../src/release.ts';
import type { PackageRelease } from '../src/launcher/package-release.ts';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, mkdtemp, rename, rm } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';

const registry = 'https://npm.pkg.github.com';
const maxFile = 5 * 1024 * 1024;
const maxFiles = 2000;
const maxTotal = 100 * 1024 * 1024;
const namePattern = /^@gunesis-game\/[a-z0-9][a-z0-9._-]*$/;
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export async function snapshot(releases: readonly PackageRelease[], origin: string, output: string, token: string, fetcher: typeof fetch = fetch, libraries: readonly Release[] = [], lockfiles?: ReadonlyMap<string, string>, launcher?: { bytes: Buffer; version: string; integrity: string }, retention = new RetainedReleases([]), historicalLocks = new RetainedLockfiles([])) {
  const current = [...releases, ...libraries];
  if (new Set(current.map(r => r.name + '@' + r.version)).size !== current.length) throw new Error('Duplicate approved release');
  const all = retention.merge(current);
  const names = [...new Set(all.map(r => r.name))];
  if (new Set(all.map(r => r.name + '@' + r.version)).size !== all.length) throw new Error('Duplicate approved release');
  if (!token || !names.length || names.length > 50 || names.some(n => !namePattern.test(n))) throw new Error('Explicit unique organisation package names and a read token required');
  if (origin !== 'https://packages.gunesis.net') throw new Error('Unexpected proposed registry origin');
  const approvedNames = new Set(names);
  if (launcher && approvedNames.has('@gunesis-game/cf-infra-launcher')) throw new Error('Launcher package name is reserved for infrastructure');
  const destination = resolve(output);
  await mkdir(dirname(destination), { recursive: true });
  const temporary = await mkdtemp(join(dirname(destination), '.package-snapshot-'));
  let count = 0, total = 0;
  async function read(url: string, archive = false): Promise<Buffer> {
    const source = new URL(url);
    if (source.origin !== registry || source.username || source.password || source.search || source.hash) throw new Error('Unexpected upstream origin');
    const signal = AbortSignal.timeout(60_000);
    let response = await fetcher(url, { signal, headers: { authorization: 'Bearer ' + token, accept: '*/*' }, redirect: archive ? 'manual' : 'error' });
    if (archive && [301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location || !URL.canParse(location)) throw new Error('Invalid archive redirect');
      const target = new URL(location);
      if (target.origin !== 'https://pkg-npm.githubusercontent.com' || target.username || target.password || target.hash) {
        throw new Error('Unexpected archive redirect host');
      }
      // The signed URL is a credential. Never log it, forward registry headers or follow another hop.
      try {
        response = await fetcher(target.href, { signal, credentials: 'omit', redirect: 'error' });
      } catch {
        throw new Error('Archive download failed');
      }
    }
    if (!response.ok || !response.body) throw new Error('Upstream request failed: ' + response.status);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxFile || total + size > maxTotal) throw new Error('Snapshot byte ceiling exceeded');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  async function save(path: string, bytes: Buffer) {
    if (++count > maxFiles || bytes.length > maxFile || (total += bytes.length) > maxTotal) throw new Error('Snapshot ceiling exceeded');
    const file = join(temporary, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes, { flag: 'wx' });
  }
  try {
    for (const name of names.sort()) {
      const document = JSON.parse((await read(registry + '/' + name.replace('/', '%2f'))).toString('utf8'));
      if (document.name !== name || !document.versions || !document['dist-tags']) throw new Error('Invalid package metadata');
      const versions: Record<string, unknown> = Object.create(null);
      const time: Record<string, string> = Object.create(null);
      for (const [version, raw] of Object.entries(document.versions)) {
        const approved = all.find(r => r.name === name && r.version === version);
        if (!approved) continue;
        const meta = raw as { name: string; version: string; dist: { tarball: string; integrity: string; shasum?: string } };
        if (!versionPattern.test(version) || meta.name !== name || meta.version !== version || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(meta.dist?.integrity)) throw new Error('Invalid version metadata');
        if (count >= maxFiles - 1) throw new Error('Snapshot file ceiling exceeded');
        const bytes = await read(meta.dist.tarball, true);
        const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
        if (integrity !== meta.dist.integrity || integrity !== approved.integrity) throw new Error('Package integrity mismatch');
        const shasum = createHash('sha1').update(bytes).digest('hex');
        const path = 'tarballs/' + name + '/' + version + '.tgz';
        await save(path, bytes);
        // Do not copy arbitrary upstream metadata or publishing credentials into the snapshot.
        const source = raw as Record<string, unknown>;
        for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
          const dependencies = source[field];
          if (dependencies === undefined) continue;
          if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) throw new Error('Invalid dependency metadata');
          for (const [dependency, specifier] of Object.entries(dependencies)) {
            if (typeof specifier !== 'string') throw new Error('Invalid dependency specifier');
            if (dependency.startsWith('@gunesis-game/') && !approvedNames.has(dependency)) throw new Error(`${name}@${version} requires unapproved scoped dependency ${dependency}`);
            if (specifier.startsWith('npm:@gunesis-game/')) {
              const target = specifier.slice(4).split('@').slice(0, 2).join('@');
              if (!approvedNames.has(target)) throw new Error(`${name}@${version} requires unapproved scoped dependency ${target}`);
            }
          }
        }
        const published = document.time?.[version];
        if (typeof published === 'string' && Number.isFinite(Date.parse(published))) time[version] = published;
        const fields = ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta', 'engines', 'os', 'cpu', 'libc', 'deprecated', 'bin'];
        const installMetadata = Object.fromEntries(fields.filter(field => Object.hasOwn(source, field)).map(field => [field, source[field]]));
        versions[version] = { name, version, ...installMetadata, dist: { integrity, shasum, tarball: origin + '/' + path, ...Object.fromEntries(['signatures', 'attestations'].filter(key => Object.hasOwn(meta.dist, key)).map(key => [key, (meta.dist as Record<string, unknown>)[key]])) } };
      }
      const selected = all.filter(r => r.name === name);
      if (selected.some(r => !Object.hasOwn(versions, r.version))) throw new Error('Approved version missing');
      const tags = Object.fromEntries(Object.entries(document['dist-tags']).filter(([, v]) => typeof v === 'string' && Object.hasOwn(versions, v)));
      if (!tags.latest) {
        const active = current.find(r => r.name === name);
        if (active) tags.latest = active.version;
      }
      // Use a flat metadata file, so package names never collide with tarball directories.
      // Encoded scoped-path behavior must be verified at the edge before deployment.
      await save(name, Buffer.from(JSON.stringify({ name, 'dist-tags': tags, versions, time })));
    }
    if (launcher) {
      if (!/^\d+\.\d+\.\d+$/.test(launcher.version) || 'sha512-' + createHash('sha512').update(launcher.bytes).digest('base64') !== launcher.integrity) throw new Error('Invalid trusted launcher archive');
      const name = '@gunesis-game/cf-infra-launcher';
      const path = 'tarballs/' + name + '/' + launcher.version + '-' + createHash('sha256').update(launcher.bytes).digest('hex') + '.tgz';
      await save(path, launcher.bytes);
      await save('launcher.json', Buffer.from(JSON.stringify({ name, version: launcher.version, integrity: launcher.integrity, tarball: origin + '/' + path })));
    }
    const retainedLocks = historicalLocks.files(all);
    const writtenLocks = new Set<string>();
    for (const [path, bytes] of retainedLocks) {
      await save(path, bytes);
      writtenLocks.add(path);
    }
    const catalogue = [];
    for (const release of [...releases].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))) {
      if (!lockfiles) { catalogue.push(release); continue; }
      const source = lockfiles.get(release.name);
      if (!source) throw new Error('Missing approved application lockfile');
      const lock = Buffer.from(new PortableLockfile().convert(source, current, release));
      const lockSha256 = createHash('sha256').update(lock).digest('hex');
      const lockPath = 'locks/' + lockSha256 + '.yaml';
      if (!writtenLocks.has(lockPath)) {
        await save(lockPath, lock);
        writtenLocks.add(lockPath);
      }
      catalogue.push({ ...release, lockSha256, lockPath: '/' + lockPath });
    }
    await save('catalogue.json', Buffer.from(JSON.stringify(catalogue)));
    await save('_headers', Buffer.from('/tarballs/*\n  Cache-Control: private, max-age=31536000, immutable\n/@gunesis-game/*\n  Cache-Control: private, no-cache\n'));
    await rename(temporary, destination);
    return { files: count, bytes: total };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
