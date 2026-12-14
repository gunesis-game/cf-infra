import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile, lstat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import type { HomeFolder } from './home-folder.ts';

export interface LauncherArchiveData {
  version: string;
  integrity: string;
  bytes: Buffer;
  hash: string;
}

/** Installs a verified, dependency-free infrastructure archive through pnpm, never in place. */
export class LauncherInstallation {
  readonly #home: HomeFolder;
  readonly #program: string;
  constructor(home: HomeFolder, program: string) {
    this.#home = home;
    this.#program = program;
    if (!isAbsolute(program)) throw new Error('Expected absolute pnpm executable');
  }

  async activate(archive: LauncherArchiveData): Promise<void> {
    const entry = await this.install(archive);
    this.#home.write('native-launcher.json', JSON.stringify({ hash: archive.hash, entry }));
  }

  async install(archive: LauncherArchiveData): Promise<string> {
    if (!/^\d+\.\d+\.\d+$/.test(archive.version) || !/^[a-f0-9]{64}$/.test(archive.hash) ||
        archive.bytes.length === 0 || archive.bytes.length > 5 * 1024 * 1024 ||
        createHash('sha256').update(archive.bytes).digest('hex') !== archive.hash ||
        'sha512-' + createHash('sha512').update(archive.bytes).digest('base64') !== archive.integrity) throw new Error('Invalid trusted launcher archive');
    const parent = this.#home.in('native-launchers');
    await mkdir(parent, { recursive: true, mode: 0o700 });
    if (!(await lstat(parent)).isDirectory()) throw new Error('Invalid launcher installation parent');
    const directory = join(parent, archive.hash + '-' + randomUUID());
    await mkdir(directory, { mode: 0o700 });
    try {
      await writeFile(join(directory, 'launcher.tgz'), archive.bytes);
      await writeFile(join(directory, 'package.json'), JSON.stringify({ private: true, engines: { pnpm: '12.29.0' }, dependencies: { '@gunesis-game/cf-infra-launcher': 'file:launcher.tgz' } }));
      await writeFile(join(directory, 'pnpm-workspace.yaml'), 'allowBuilds: {}\nstrictDepBuilds: true\n');
      const env: NodeJS.ProcessEnv = {};
      for (const key of ['PATH','Path','SystemRoot','WINDIR','HOME','USERPROFILE','TEMP','TMP','TMPDIR','LOCALAPPDATA','APPDATA']) if (process.env[key]) env[key] = process.env[key];
      env.PNPM_HOME = this.#home.in('toolchain','home');
      await promisify(execFile)(this.#program, ['install','--offline','--prod','--ignore-scripts','--ignore-pnpmfile','--no-frozen-lockfile'], { cwd: directory, env, timeout: 120_000, windowsHide: true });
      const root = await realpath(join(directory,'node_modules','@gunesis-game','cf-infra-launcher'));
      const rel = relative(await realpath(directory), root);
      if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('Launcher installation escapes its directory');
      const manifest = JSON.parse(await readFile(join(root,'package.json'),'utf8'));
      if (manifest.name !== '@gunesis-game/cf-infra-launcher' || manifest.version !== archive.version || manifest.dependencies || manifest.optionalDependencies || manifest.peerDependencies || manifest.scripts) throw new Error('Unexpected installed launcher manifest');
      const entry = join(root,'launcher','bin.mjs');
      if (!(await lstat(entry)).isFile() || relative(root, await realpath(entry)) !== join('launcher', 'bin.mjs')) throw new Error('Missing launcher entry');
      await promisify(execFile)(process.execPath, [entry, '--verify-install'], { cwd: directory, env: { ...env, CF_INFRA_HOME: this.#home.path }, timeout: 15_000, windowsHide: true });
      return entry;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
}
