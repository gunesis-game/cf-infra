import { createHash } from 'node:crypto';
import type { CompliantApp } from './compliant-app.ts';
import type { PackedModules } from './launcher/packed-modules.ts';
import { ModuleCollector } from './module-collector.ts';
import type { PackedApp } from './packed-app.ts';
import type { Release } from './release.ts';

/**
 * Puts an installed app and its dependencies into one file, which the launcher runs in Node.js.
 * Must run without `--conditions` for Workers, because Node then finds the dependencies as it would on the user's computer.
 */
export class AppPacker {
  readonly #port: number;
  /** Half of the 25 MiB that Cloudflare accepts for a static file. */
  readonly #sizeLimit = 12.5 * 1024 * 1024;

  /** Takes the port that the launcher uses on every computer. */
  constructor(port: number) {
    this.#port = port;
  }

  /** Takes the folder that the app is installed in. */
  pack(root: string, release: Release, { entry, takes, stateful, pathUrl }: CompliantApp): PackedApp {
    // The launcher cannot reach a store yet.
    if (stateful.length > 0) throw new Error(`the app keeps data, in ${stateful.join(', ')}; apps that keep data cannot be delivered yet`);
    const name = release.name.slice(release.name.indexOf('/') + 1);
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) throw new Error(`"${name}" cannot be part of a host name`);
    const modules = new Map<string, string>();
    const packed: PackedModules = { entry: new ModuleCollector(modules, root, 'app').add(entry), modules: Object.fromEntries(modules) };
    const content = JSON.stringify(packed);
    const size = Buffer.byteLength(content);
    if (size > this.#sizeLimit) throw new Error(`the packed app is ${size} bytes, over the limit of ${this.#sizeLimit}`);
    const address = new URL(`http://${name}.localhost:${this.#port}`);
    // Not resolved against the host, because a path such as "//other.example/" would replace it.
    address.pathname = pathUrl.pathname;
    const sha256 = createHash('sha256').update(content).digest('hex');
    // The hash is in the name because a new build of the same version can differ.
    const file = `/apps/${name}-${sha256.slice(0, 16)}.json`;
    return { content, listed: { name, version: release.version, file, sha256, pathUrl: address.href, takes } };
  }
}
