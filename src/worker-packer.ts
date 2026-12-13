import { join } from 'node:path';
import { ModuleCollector } from './module-collector.ts';
import type { WorkerCode } from './worker-code.ts';

/** Collects the modules of the Worker behind the page. */
export class WorkerPacker {
  readonly #sourceDir: string;

  /** Takes the `src` folder of this repository. */
  constructor(sourceDir: string) {
    this.#sourceDir = sourceDir;
  }

  pack(): WorkerCode {
    const modules = new Map<string, string>();
    const main = new ModuleCollector(modules, this.#sourceDir, 'code').add(join(this.#sourceDir, 'worker/main.ts'));
    return { main, modules };
  }
}
