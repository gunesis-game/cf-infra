import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { Verdict } from './verdict.ts';

/**
 * Checks a published package against the contract by running the contract package's own pnpm hook on it,
 * so that the rules exist in one place only. The app's code is read, never run.
 */
export class ContractChecker {
  readonly #contractDir: string;
  readonly #record = 'config/cf-infra.json';

  constructor(contractDir: string) {
    this.#contractDir = contractDir;
  }

  async check(packageDir: string): Promise<Verdict> {
    const { exports } = await this.#manifest(packageDir);
    const configured = existsSync(join(packageDir, this.#record));
    if (!configured && exports?.['./bootstrap'] === undefined) return { app: false, problems: [] };
    // Without the record the hook would take the package for a new project, and be lenient.
    if (!configured) return { app: true, problems: [`published without ${this.#record}; "files" in package.json must include config and src`] };

    const problems = await this.#runHook(packageDir, exports);
    if (problems.length > 0) return { app: true, problems };
    const entry = resolve(packageDir, exports['./bootstrap']);
    if (relative(packageDir, entry).startsWith('..')) return { app: true, problems: ['./bootstrap is outside the package'] };
    return { app: true, problems: [], entry };
  }

  /** The hook corrects what it can, so it gets a copy, and any correction to the exports is a problem. */
  async #runHook(packageDir: string, published: unknown): Promise<string[]> {
    const copy = await mkdtemp(join(tmpdir(), 'cf-infra-check-'));
    try {
      await cp(packageDir, copy, { recursive: true });
      const { hooks } = await import(pathToFileURL(join(this.#contractDir, 'pnpmfile.mjs')).href);
      await hooks.updateConfig({ rootProjectManifestDir: copy });
      const { exports } = await this.#manifest(copy);
      return isDeepStrictEqual(exports, published) ? [] : ['"exports" in package.json does not match the classes in src/'];
    } catch (error) {
      return [(error as Error).message];
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  }

  async #manifest(dir: string): Promise<Record<string, any>> {
    return JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  }
}
