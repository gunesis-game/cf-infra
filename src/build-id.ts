import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Changes when anything in this repository changes that can affect a delivered Worker. */
export class BuildId {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
  }

  compute(): string {
    const sources = readdirSync(join(this.#dir, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts'))
      .map((name) => `src/${name.replaceAll('\\', '/')}`);
    const hash = createHash('sha256');
    // The lockfile pins the contract version.
    for (const name of [...sources.sort(), 'pnpm-lock.yaml']) {
      hash.update(`${name}\n${readFileSync(join(this.#dir, name), 'utf8').replaceAll('\r\n', '\n')}\n`);
    }
    return hash.digest('hex');
  }
}
