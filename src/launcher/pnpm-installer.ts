import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import type { HomeFolder } from './home-folder.ts';

interface ApprovedRelease {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  readonly entry: string;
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

  async install(release: ApprovedRelease): Promise<{ folder: string; entry: string }> {
    const { name, version, entry, integrity } = release;
    if (!/^@gunesis-game\/[a-z0-9][a-z0-9-]*$/.test(name) || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity)) throw new Error('Invalid approved release');
    if (!entry || entry.split('/').some(p => !/^[A-Za-z0-9_@.-]+$/.test(p) || /^\.+$/.test(p))) throw new Error('Invalid package entry');
    const parent = this.#home.in('pnpm-apps', name.slice(name.indexOf('/') + 1));
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const staged = join(parent, randomUUID() + '.unfinished');
    const folder = join(parent, version + '-' + randomUUID());
    await mkdir(staged, { mode: 0o700 });
    try {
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
        for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) if (process.env[key]) env[key] = process.env[key];
        env.PNPM_CONFIG_NPMRC_AUTH_FILE = auth;
        env.CF_INFRA_REGISTRY_TOKEN = token;
        try {
          await this.#run(this.#program, ['install', '--prod', '--ignore-scripts', '--ignore-pnpmfile', '--no-frozen-lockfile'], staged, env);
        } catch {
          throw new Error('pnpm installation failed');
        }
      } finally {
        await rm(auth, { force: true });
      }
      // The catalogue integrity is mandatory, not merely the registry's own advertised checksum.
      const lock = await readFile(join(staged, 'pnpm-lock.yaml'), 'utf8');
      // Full structured lockfile verification is required before integration; do not activate a package on a substring check.
      if (!lock) throw new Error('pnpm produced no lockfile');
      const root = await realpath(join(staged, 'node_modules', name));
      const target = await realpath(join(root, entry));
      const inside = (base: string, child: string) => {
        const path = relative(base, child);
        return path !== '' && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
      };
      if (!inside(await realpath(staged), root) || !inside(root, target)) throw new Error('Installed entry escapes its package');
      // Intentionally fail closed until pnpm lockfile integrity verification is wired up.
      throw new Error('Catalogue integrity verification is not implemented; installation cannot be activated');
    } finally {
      await rm(staged, { recursive: true, force: true });
    }
  }
}
