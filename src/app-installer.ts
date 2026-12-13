import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Release } from './release.ts';

/** Installs one published app and its dependencies in a folder of its own. Never runs package scripts. */
export class AppInstaller {
  readonly #rulesDir: string;

  /** Takes the folder with the .npmrc and pnpm-workspace.yaml that apply to the installation. */
  constructor(rulesDir: string) {
    this.#rulesDir = rulesDir;
  }

  /** Calls back with the installation folder, and removes it afterwards. */
  async use<Result>(release: Release, callback: (root: string) => Promise<Result>): Promise<Result> {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cf-infra-app-')));
    try {
      for (const name of ['.npmrc', 'pnpm-workspace.yaml']) await copyFile(join(this.#rulesDir, name), join(root, name));
      const manifest = { private: true, type: 'module', dependencies: { [release.name]: release.version } };
      await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
      await this.#install(root);
      return await callback(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  async #install(root: string): Promise<void> {
    const { CF_INFRA_TOKEN: _token, ...env } = process.env;
    try {
      await promisify(execFile)('pnpm', ['install', '--prod', '--ignore-scripts', '--ignore-pnpmfile'], { cwd: root, env });
    } catch (error) {
      const { stdout, stderr } = error as { stdout?: string; stderr?: string };
      throw new Error(`pnpm install failed: ${(stderr || stdout || String(error)).trim().slice(-2000)}`);
    }
  }
}
