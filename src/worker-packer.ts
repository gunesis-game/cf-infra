import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import type { WorkerCode } from './worker-code.ts';

/** Reads the modules of a Worker of ours, as JavaScript. A Worker only imports modules from its own folder. */
export class WorkerPacker {
  readonly #sourceDir: string;

  /** Takes the `src` folder of this repository. */
  constructor(sourceDir: string) {
    this.#sourceDir = sourceDir;
  }

  /** `worker` is the one behind the page, and `relay` the one that has the relay. */
  pack(name: 'worker' | 'relay' = 'worker'): WorkerCode {
    const folder = join(this.#sourceDir, name);
    const modules = readdirSync(folder).map((file): [string, string] => {
      const code = stripTypeScriptTypes(readFileSync(join(folder, file), 'utf8').replaceAll('\r\n', '\n'));
      return [this.#script(file), code.replace(/(?<= from ')\.\/.+(?=';$)/gm, (path) => this.#script(path))];
    });
    return { main: 'main.js', modules: new Map(modules) };
  }

  #script(file: string): string {
    return file.replace(/\.ts$/, '.js');
  }
}
