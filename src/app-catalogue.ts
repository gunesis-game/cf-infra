import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { CompliantApp } from './compliant-app.ts';
import { ModulePolicy } from './module-policy.ts';
import type { ApprovedApp } from './approved-app.ts';
import type { Release } from './release.ts';

/**
 * Checks the installed module graph and records package-relative entry and page wiring.
 */
export class AppCatalogue {
  readonly #port: number;
  readonly #hostKey: string;

  /** Takes the port that the launcher uses on every computer, and the key of the one that runs the central app, or an empty text. */
  constructor(port: number, hostKey: string) {
    this.#port = port;
    this.#hostKey = hostKey;
  }

  /** Takes the folder that the app is installed in. */
  describe(root: string, release: Release, { entry, wiring, pathUrl }: CompliantApp): ApprovedApp {
    const name = release.name.slice(release.name.indexOf('/') + 1);
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) throw new Error(`"${name}" cannot be part of a host name`);
    new ModulePolicy(root).check(entry);
    const address = new URL(`http://${name}.localhost:${this.#port}`);
    // Not resolved against the host, because a path such as "//other.example/" would replace it.
    address.pathname = pathUrl.pathname;
    const computer = wiring.relayed === undefined ? {} : { computer: this.#hostKey };
    const packageDir = realpathSync(join(root, 'node_modules', release.name));
    const originalEntry = relative(packageDir, realpathSync(entry));
    if (!originalEntry || isAbsolute(originalEntry) || originalEntry === '..' || originalEntry.startsWith('..' + sep)) throw new Error('App entry escapes the package');
    const original = { ...release, entry: originalEntry.split(sep).join('/') };
    return { release: original, listed: { name, package: release.name, version: release.version, pathUrl: address.href, wiring, ...computer } };
  }
}
