import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join } from 'node:path';
import type { WorkerCode } from './worker-code.ts';

/** Reads the modules of a Worker of ours, as JavaScript: the first one, and everything that it imports. All go in one folder. */
export class WorkerPacker {
  readonly #sourceDir: string;

  /** Takes the `src` folder of this repository. */
  constructor(sourceDir: string) {
    this.#sourceDir = sourceDir;
  }

  /** `worker` is the one behind the page, and `relay` the one that has the relay. */
  pack(name: 'worker' | 'relay' = 'worker'): WorkerCode {
    const modules = new Map<string, string>();
    const paths = new Set([join(this.#sourceDir, name, 'main.ts')]);
    // A set also gives what is added to it meanwhile.
    for (const path of paths) {
      if (modules.has(this.#script(path))) throw new Error(`two modules of the Worker ${name} are named ${basename(path)}`);
      // Imports of types are gone after this.
      const code = stripTypeScriptTypes(readFileSync(path, 'utf8').replaceAll('\r\n', '\n'));
      modules.set(this.#script(path), code.replace(/(?<= from ')\.\.?\/.+(?=';$)/gm, (imported) => {
        paths.add(join(dirname(path), imported));
        return `./${this.#script(imported)}`;
      }));
    }
    return { main: 'main.js', modules };
  }

  #script(path: string): string {
    return basename(path).replace(/\.ts$/, '.js');
  }
}
