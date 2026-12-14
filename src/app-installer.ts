import { copyFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pnpm } from './pnpm.ts';
import type { Release } from './release.ts';

/** Installs one published app and its dependencies in a folder of its own, to check it. */
export class AppInstaller {
  readonly #contractDir: string;
  readonly #pnpm: Pnpm;

  /** Takes the folder of the contract package, whose registry and supply-chain settings apply to the installation. */
  constructor(contractDir: string, pnpm: Pnpm) {
    this.#contractDir = contractDir;
    this.#pnpm = pnpm;
  }

  /** Calls back with the installation folder, and removes it afterwards. */
  async use<Result>(release: Release, callback: (root: string) => Promise<Result>): Promise<Result> {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cf-infra-app-')));
    try {
      await copyFile(join(this.#contractDir, 'npmrc'), join(root, '.npmrc'));
      await copyFile(join(this.#contractDir, 'pnpm-workspace.yaml'), join(root, 'pnpm-workspace.yaml'));
      const manifest = { private: true, type: 'module', dependencies: { [release.name]: release.version } };
      await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
      await this.#pnpm.run(root, 'install', '--prod', '--ignore-pnpmfile');
      return await callback(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}
