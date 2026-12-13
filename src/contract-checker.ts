import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Verdict } from './verdict.ts';

/** Asks the contract package whether an installed package is a compliant app. It has no rules of its own. */
export class ContractChecker {
  readonly #check: (dir: string) => string[];

  /** Takes the contract package's check, which reads a published package without changing or running it. */
  constructor(check: (dir: string) => string[]) {
    this.#check = check;
  }

  async check(packageDir: string): Promise<Verdict> {
    const { cfInfra, exports } = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
    // The contract package puts this field in every app.
    if (cfInfra === undefined) return { app: false, problems: [] };
    const problems = this.#check(packageDir);
    return problems.length > 0 ? { app: true, problems } : { app: true, problems, entry: join(packageDir, exports['./bootstrap']) };
  }
}
