import { join } from 'node:path';
import { ModuleCollector } from './module-collector.ts';
import type { WorkerCode } from './worker-code.ts';

/** Collects the modules of a Worker of ours. */
export class WorkerPacker {
  readonly #sourceDir: string;

  /** Takes the `src` folder of this repository. */
  constructor(sourceDir: string) {
    this.#sourceDir = sourceDir;
  }

  /** `worker` is the one behind the page, and `relay` the one that has the relay. */
  pack(name: 'worker' | 'relay' = 'worker'): WorkerCode {
    const modules = new Map<string, string>();
    const main = new ModuleCollector(modules, this.#sourceDir, 'code').add(join(this.#sourceDir, name, 'main.ts'));
    return { main, modules };
  }
}
