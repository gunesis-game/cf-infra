import { join } from 'node:path';
import type { Mount } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/mount.ts';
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

  /** Takes the real address of the app, with the path and state that it declares. */
  build(appRoot: string, appEntry: string, { pathUrl, state }: Mount): Map<string, string> {
    // Workers may start and drop instances at any moment, so this host cannot keep an app's memory.
    if (state !== 'stateless') throw new Error(`the app declares that it is ${state}; only stateless apps can be delivered`);
    const modules = new Map<string, string>();
    const collector = new ModuleCollector(modules, this.#hostDir, 'host');
    const host = collector.add(join(this.#hostDir, 'host.ts'));
    const mount = collector.add(join(this.#hostDir, 'deployed-mount.ts'));
    const app = new ModuleCollector(modules, appRoot, 'app').add(appEntry);
    modules.set(this.mainModule, [
      `import * as app from './${app}';`,
      `import { DeployedMount } from './${mount}';`,
      `import { Host } from './${host}';`,
      `const host = new Host(app, new DeployedMount(${JSON.stringify(pathUrl.href)}, ${JSON.stringify(state)}));`,
      'export default { fetch: (request, env, context) => host.fetch(request, env, context) };',
      '',
    ].join('\n'));
    const size = [...modules.values()].reduce((total, code) => total + Buffer.byteLength(code), 0);
    if (size > this.#sizeLimit) throw new Error(`the Worker is ${size} bytes, over the limit of ${this.#sizeLimit}`);
    return modules;
  }
}
