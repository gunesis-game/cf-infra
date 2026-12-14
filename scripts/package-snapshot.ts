import { createHash } from 'node:crypto';
import { mkdir, writeFile, mkdtemp, rename, rm } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';

const registry = 'https://npm.pkg.github.com';
const maxFile = 5 * 1024 * 1024;
const maxFiles = 2000;
const maxTotal = 100 * 1024 * 1024;
const namePattern = /^@gunesis-game\/[a-z0-9][a-z0-9._-]*$/;
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export async function snapshot(names: string[], origin: string, output: string, token: string, fetcher: typeof fetch = fetch) {
  if (!token || !names.length || names.length > 50 || new Set(names).size !== names.length || names.some(n => !namePattern.test(n))) throw new Error('Explicit unique organisation package names and a read token required');
  if (origin !== 'https://packages.gunesis.net') throw new Error('Unexpected proposed registry origin');
  const destination = resolve(output);
  await mkdir(dirname(destination), { recursive: true });
  const temporary = await mkdtemp(join(dirname(destination), '.package-snapshot-'));
  let count = 0, total = 0;
  async function read(url: string): Promise<Buffer> {
    if (new URL(url).origin !== registry) throw new Error('Unexpected upstream origin');
    const response = await fetcher(url, { headers: { authorization: 'Bearer ' + token, accept: '*/*' }, redirect: 'error' });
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
      for (const [version, raw] of Object.entries(document.versions)) {
        const meta = raw as { name: string; version: string; dist: { tarball: string; integrity: string; shasum?: string } };
        if (!versionPattern.test(version) || meta.name !== name || meta.version !== version || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(meta.dist?.integrity)) throw new Error('Invalid version metadata');
        if (count >= maxFiles - 1) throw new Error('Snapshot file ceiling exceeded');
        const bytes = await read(meta.dist.tarball);
        const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
        if (integrity !== meta.dist.integrity) throw new Error('Package integrity mismatch');
        const shasum = createHash('sha1').update(bytes).digest('hex');
        const path = 'tarballs/' + name + '/' + version + '.tgz';
        await save(path, bytes);
        versions[version] = { ...meta, dist: { integrity, shasum, tarball: origin + '/' + path } };
      }
      if (!Object.keys(versions).length || Object.values(document['dist-tags']).some(v => typeof v !== 'string' || !Object.hasOwn(versions, v))) throw new Error('Invalid distribution tags');
      // Use a flat metadata file, so package names never collide with tarball directories.
      // Encoded scoped-path behavior must be verified at the edge before deployment.
      await save(name, Buffer.from(JSON.stringify({ name, 'dist-tags': document['dist-tags'], versions })));
    }
    await save('_headers', Buffer.from('/tarballs/*\n  Cache-Control: private, max-age=31536000, immutable\n/@gunesis-game/*\n  Cache-Control: private, no-cache\n'));
    await rename(temporary, destination);
    return { files: count, bytes: total };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const names = JSON.parse(process.env.PACKAGE_NAMES ?? '[]');
  if (!Array.isArray(names)) throw new Error('PACKAGE_NAMES must be a JSON array');
  const result = await snapshot(names, 'https://packages.gunesis.net', process.argv[2], process.env.GITHUB_TOKEN ?? '');
  console.log('Validated snapshot: %d files, %d bytes', result.files, result.bytes);
}
