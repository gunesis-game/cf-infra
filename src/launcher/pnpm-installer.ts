import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile, lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import type { HomeFolder } from './home-folder.ts';

import type { PackageRelease } from './package-release.ts';

export interface ApprovedRelease extends PackageRelease {
  /** SHA-256 of the complete CI-validated frozen lockfile. */
  readonly lockSha256: string;
}

/** Stages an approved package through pnpm; never changes a running installation. */
export class PnpmInstaller {
  readonly #home: HomeFolder;
  readonly #program: string;
  readonly #token: () => Promise<string>;
  readonly #run: (program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<void>;

  constructor(home: HomeFolder, program: string, token: () => Promise<string>, run = async (program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => {
    await promisify(execFile)(program, args, { cwd, env, timeout: 300_000, windowsHide: true });
  }) {
    if (!isAbsolute(program)) throw new Error('pnpm must be an absolute trusted program path');
    this.#home = home;
    this.#program = program;
    this.#token = token;
    this.#run = run;
  }

  /** Only call at startup, before any app processes are registered. Keep the newest two complete versions for rollback. */
  async clean(): Promise<void> {
    const base = this.#home.in('pnpm-apps');
    let names: string[];
    try { names = await readdir(base); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    for (const name of names) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) continue;
      const parent = join(base, name);
      const info = await lstat(parent);
      if (!info.isDirectory() || info.isSymbolicLink()) continue;
      const versions: { name: string; time: number }[] = [];
      for (const child of await readdir(parent)) {
        if (!/^[a-f0-9]{64}$/.test(child)) continue;
        const info = await lstat(join(parent, child));
        if (info.isDirectory() && !info.isSymbolicLink()) versions.push({ name: child, time: info.mtimeMs });
      }
      versions.sort((a, b) => b.time - a.time);
      for (const version of versions.slice(2)) await rm(join(parent, version.name), { recursive: true, force: true });
    }
  }

  async install(release: ApprovedRelease, lockfile: Uint8Array): Promise<{ folder: string; entry: string }> {
    const { name, version, entry, integrity, lockSha256 } = release;
    if (!/^[a-f0-9]{64}$/.test(lockSha256) || lockfile.byteLength === 0 || lockfile.byteLength > 1024 * 1024 || createHash('sha256').update(lockfile).digest('hex') !== lockSha256) throw new Error('Approved lockfile integrity mismatch');
    if (!/^@gunesis-game\/[a-z0-9][a-z0-9-]*$/.test(name) || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity)) throw new Error('Invalid approved release');
    if (!entry || entry.split('/').some(p => !/^[A-Za-z0-9_@.-]+$/.test(p) || /^\.+$/.test(p))) throw new Error('Invalid package entry');
    const parent = this.#home.in('pnpm-apps', name.slice(name.indexOf('/') + 1));
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const staged = join(parent, randomUUID() + '.unfinished');
    const folder = join(parent, lockSha256);
    const verify = async (directory: string) => {
      if ((await lstat(directory)).isSymbolicLink()) throw new Error('Unexpected installation symlink');
      const base = await realpath(directory);
      const root = await realpath(join(directory, 'node_modules', name));
      const target = await realpath(join(root, entry));
      const inside = (parent: string, child: string) => {
        const path = relative(parent, child);
        return path !== '' && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
      };
      if (!inside(base, root) || !inside(root, target)) throw new Error('Installed entry escapes its package');
      const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
      if (manifest.name !== name || manifest.version !== version) throw new Error('Installed package differs from approved release');
      if (createHash('sha256').update(await readFile(join(directory, 'pnpm-lock.yaml'))).digest('hex') !== lockSha256) throw new Error('Frozen lockfile changed');
      return relative(base, target);
    };
    try { await lstat(folder); return { folder, entry: join(folder, await verify(folder)) }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await mkdir(staged, { mode: 0o700 });
    try {
      await writeFile(join(staged, 'pnpm-lock.yaml'), lockfile);
      await writeFile(join(staged, 'package.json'), JSON.stringify({ private: true, type: 'module', packageManager: 'pnpm@12.29.0', dependencies: { [name]: version } }));
      await writeFile(join(staged, '.npmrc'), 'registry=https://registry.npmjs.org/\n@gunesis-game:registry=https://packages.gunesis.net/\n');
      // A private installation directory keeps real dependency paths inside the app's read boundary.
      // No user-level credentials are copied into the app.
      await writeFile(join(staged, 'pnpm-workspace.yaml'), 'minimumReleaseAge: 10080\nminimumReleaseAgeExclude:\n  - "@gunesis-game/*"\nminimumReleaseAgeStrict: true\ntrustPolicy: no-downgrade\ntrustLockfile: false\nblockExoticSubdeps: true\nstrictDepBuilds: true\nallowBuilds: {}\n');
      const auth = this.#home.in('pnpm-auth-' + randomUUID() + '.ini');
      const token = await this.#token();
      if (!/^[A-Za-z0-9._~+\/=-]+$/.test(token)) throw new Error('Invalid registry credential');
      try {
        await writeFile(auth, '//packages.gunesis.net/:_authToken=${CF_INFRA_REGISTRY_TOKEN}\n', { mode: 0o600, flag: 'wx' });
        // Do not inherit arbitrary secrets, configuration, or credentials from the caller.
        const env: NodeJS.ProcessEnv = {};
        for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) if (process.env[key]) env[key] = process.env[key];
        env.PNPM_CONFIG_NPMRC_AUTH_FILE = auth;
        env.PNPM_HOME = this.#home.in('toolchain', 'home');
        env.CF_INFRA_REGISTRY_TOKEN = token;
        try {
          await this.#run(this.#program, ['install', '--prod', '--ignore-scripts', '--ignore-pnpmfile', '--frozen-lockfile'], staged, env);
        } catch {
          throw new Error('pnpm installation failed');
        }
      } finally {
        await rm(auth, { force: true });
      }
      // CI must validate the root and dependency closure before approving the lockfile hash.
      // pnpm itself verifies the tarball integrity in the frozen lockfile.
      const lock = await readFile(join(staged, 'pnpm-lock.yaml'));
      if (createHash('sha256').update(lock).digest('hex') !== lockSha256) throw new Error('Frozen lockfile changed');
      const relativeEntry = await verify(staged);
      await rename(staged, folder);
      return { folder, entry: join(folder, relativeEntry) };
    } finally {
      await rm(staged, { recursive: true, force: true });
    }
  }
}
