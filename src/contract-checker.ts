import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Verdict } from './verdict.ts';

/** Asks the contract package whether an installed package is a compliant app, and how to create it. It has no rules of its own. */
export class ContractChecker {
  readonly #check: (dir: string) => string[];
  readonly #wiring: (dir: string) => { name: string; file: string; takes: string[] }[];

  /** Takes the contract package's functions, which read a published package without changing or running it. */
  constructor(check: (dir: string) => string[], wiring: (dir: string) => { name: string; file: string; takes: string[] }[]) {
    this.#check = check;
    this.#wiring = wiring;
  }

  async check(packageDir: string): Promise<Verdict> {
    const { cfInfra } = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
    // The contract package puts this field in every app.
    if (cfInfra === undefined) return { app: false, problems: [] };
    const problems = this.#check(packageDir);
    if (problems.length > 0) return { app: true, problems };
    // The Bootstrap class comes last, after the Stateful classes that it takes.
    const classes = this.#wiring(packageDir);
    const bootstrap = classes[classes.length - 1];
    return {
      app: true,
      problems,
      compliant: {
        pathUrl: new URL(cfInfra.pathUrl),
        entry: join(packageDir, bootstrap.file),
        takes: bootstrap.takes,
        stateful: classes.slice(0, -1).map(({ name }) => name),
      },
    };
  }
}
