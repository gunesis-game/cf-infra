import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Verdict } from './verdict.ts';

/** Asks the contract package whether an installed package is a compliant app, and how to create it. It has no rules of its own. */
export class ContractChecker {
  readonly #check: (dir: string) => string[];
  readonly #wiring: (dir: string) => { app: { file: string; takes: string[] }; stateful: { name: string }[] };

  /** Takes the contract package's functions, which read a published package without changing or running it. */
  constructor(check: (dir: string) => string[], wiring: (dir: string) => { app: { file: string; takes: string[] }; stateful: { name: string }[] }) {
    this.#check = check;
    this.#wiring = wiring;
  }

  async check(packageDir: string): Promise<Verdict> {
    const { cfInfra } = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
    // The contract package puts this field in every app.
    if (cfInfra === undefined) return { app: false, problems: [] };
    const problems = this.#check(packageDir);
    if (problems.length > 0) return { app: true, problems };
    const { app, stateful } = this.#wiring(packageDir);
    return {
      app: true,
      problems,
      compliant: {
        pathUrl: new URL(cfInfra.pathUrl),
        entry: join(packageDir, app.file),
        takes: app.takes,
        stateful: stateful.map(({ name }) => name),
      },
    };
  }
}
