import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Changes when anything in this repository changes that can affect the page. */
export class BuildId {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
  }

  compute(): string {
    const sources = readdirSync(join(this.#dir, 'src'), { recursive: true, encoding: 'utf8' })
      .map((name) => `src/${name.replaceAll('\\', '/')}`)
      .filter((name) => statSync(join(this.#dir, name)).isFile());
    const hash = createHash('sha256');
    // The lockfile pins the contract version.
    for (const name of [...sources.sort(), 'deliver.ts', 'scripts/access.ts', 'pnpm-lock.yaml']) {
      hash.update(`${name}\n${readFileSync(join(this.#dir, name), 'utf8').replaceAll('\r\n', '\n')}\n`);
    }
    return hash.digest('hex');
  }
}
