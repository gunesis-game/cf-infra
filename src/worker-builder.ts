import { join } from 'node:path';
import { ModuleCollector } from './module-collector.ts';

/** Builds the modules of a Worker from the host in this repository and an installed app. */
export class WorkerBuilder {
  readonly mainModule = 'main.js';
  readonly #hostDir: string;
  /** Half of the 64 MiB that Workers allows. */
  readonly #sizeLimit = 32 * 1024 * 1024;

  constructor(hostDir: string) {
    this.#hostDir = hostDir;
  }

  build(appRoot: string, appEntry: string): Map<string, string> {
    const modules = new Map<string, string>();
    const host = new ModuleCollector(modules, this.#hostDir, 'host').add(join(this.#hostDir, 'host.ts'));
    const app = new ModuleCollector(modules, appRoot, 'app').add(appEntry);
    modules.set(this.mainModule, [
      `import * as app from './${app}';`,
      `import { Host } from './${host}';`,
      'const host = new Host(app);',
      'export default { fetch: (request, env, context) => host.fetch(request, env, context) };',
      '',
    ].join('\n'));
    const size = [...modules.values()].reduce((total, code) => total + Buffer.byteLength(code), 0);
    if (size > this.#sizeLimit) throw new Error(`the Worker is ${size} bytes, over the limit of ${this.#sizeLimit}`);
    return modules;
  }
}
