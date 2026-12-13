import { join } from 'node:path';
import type { CompliantApp } from './compliant-app.ts';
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

  /** Takes the folder that the app is installed in, and the real address of the app. */
  build(appRoot: string, { entry, takes, stateful }: CompliantApp, address: URL): Map<string, string> {
    // This host has nowhere to keep an app's data yet.
    if (stateful.length > 0) throw new Error(`the app keeps data, in ${stateful.join(', ')}; apps that keep data cannot be delivered yet`);
    const modules = new Map<string, string>();
    const collector = new ModuleCollector(modules, this.#hostDir, 'host');
    const host = collector.add(join(this.#hostDir, 'host.ts'));
    const mount = collector.add(join(this.#hostDir, 'deployed-mount.ts'));
    const app = new ModuleCollector(modules, appRoot, 'app').add(entry);
    modules.set(this.mainModule, [
      `import * as app from './${app}';`,
      `import { DeployedMount } from './${mount}';`,
      `import { Host } from './${host}';`,
      // The contract guarantees that the Bootstrap class is the only export, whatever its name is.
      'const [App] = Object.values(app);',
      `const mount = new DeployedMount(${JSON.stringify(address.href)});`,
      // Without Stateful interfaces, the mount is all that a constructor can take.
      `const host = new Host(() => new App(${takes.includes('Mount') ? 'mount' : ''}), mount.pathUrl.pathname);`,
      'export default { fetch: (request, env, context) => host.fetch(request, context) };',
      '',
    ].join('\n'));
    const size = [...modules.values()].reduce((total, code) => total + Buffer.byteLength(code), 0);
    if (size > this.#sizeLimit) throw new Error(`the Worker is ${size} bytes, over the limit of ${this.#sizeLimit}`);
    return modules;
  }
}
