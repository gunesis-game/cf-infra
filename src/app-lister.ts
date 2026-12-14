import { relative, sep } from 'node:path';
import type { CompliantApp } from './compliant-app.ts';
import type { ListedApp } from './launcher/listed-app.ts';
import type { Release } from './release.ts';

/** Describes an app for the list on the page. */
export class AppLister {
  readonly #port: number;
  readonly #centralComputer: string;

  /** Takes the port that the launcher uses on every computer, and the key of the one that runs the central app, or an empty text. */
  constructor(port: number, centralComputer: string) {
    this.#port = port;
    this.#centralComputer = centralComputer;
  }

  /** Takes the folder of the package itself. */
  list(packageDir: string, release: Release, { entry, wiring, pathUrl }: CompliantApp): ListedApp {
    const name = release.name.slice(release.name.indexOf('/') + 1);
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) throw new Error(`"${name}" cannot be part of a host name`);
    const address = new URL(`http://${name}.localhost:${this.#port}`);
    // Not resolved against the host, because a path such as "//other.example/" would replace it.
    address.pathname = pathUrl.pathname;
    const computer = wiring.relayed === undefined ? {} : { computer: this.#centralComputer };
    return { name, package: release.name, version: release.version, entry: relative(packageDir, entry).split(sep).join('/'), pathUrl: address.href, wiring, ...computer };
  }
}
