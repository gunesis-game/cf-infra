import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ListedApp } from './launcher/listed-app.ts';
import type { PackageRegistry } from './package-registry.ts';
import type { PackedLauncher } from './packed-launcher.ts';
import type { Pnpm } from './pnpm.ts';

/** Makes the one project that every computer installs: the launcher, Node.js and all apps, with the lockfile of pnpm. */
export class ProjectBuilder {
  readonly #packages: PackageRegistry;
  readonly #launcher: PackedLauncher;
  readonly #node: string | undefined;
  readonly #libraries: Readonly<Record<string, string>>;
  readonly #origin: string;
  readonly #settings: string;
  readonly #pnpm: Pnpm;

  /**
   * Takes the version of Node.js, the versions of the libraries that the launcher uses, the origin of the page, and the supply-chain settings as `pnpm-workspace.yaml`.
   * Without a version, the project has no Node.js of its own.
   */
  constructor(packages: PackageRegistry, launcher: PackedLauncher, node: string | undefined, libraries: Readonly<Record<string, string>>, origin: string, settings: string, pnpm: Pnpm) {
    this.#packages = packages;
    this.#launcher = launcher;
    this.#node = node;
    this.#libraries = libraries;
    this.#origin = origin;
    this.#settings = settings;
    this.#pnpm = pnpm;
  }

  /** The project that the bootstrap script installs, before anyone has signed in. The launcher is next to it. It needs no libraries before it has apps. */
  first(): string {
    return this.#manifest([[this.#launcher.name, 'file:launcher.tgz']]);
  }

  /** Returns the files of the project, and the files of its packages for the page. */
  async build(apps: ListedApp[]): Promise<{ project: Record<string, string>; files: Map<string, string | Buffer> }> {
    const folder = await mkdtemp(join(tmpdir(), 'cf-infra-project-'));
    try {
      const manifest = this.#manifest([[this.#launcher.name, this.#launcher.version], ...Object.entries(this.#libraries), ...apps.map((app): [string, string] => [app.package, app.version])]);
      await writeFile(join(folder, 'package.json'), manifest);
      await this.#packages.serve(async (origin) => {
        // With a cache of its own, because pnpm remembers packages by their address, and another registry can have had this port.
        await writeFile(join(folder, 'pnpm-workspace.yaml'), `${this.#workspace(origin)}cacheDir: ${JSON.stringify(join(folder, 'cache'))}\n`);
        await this.#pnpm.run(folder, 'install', '--lockfile-only', '--ignore-pnpmfile');
      });
      const lockfile = await readFile(join(folder, 'pnpm-lock.yaml'), 'utf8');
      const project = { 'package.json': manifest, 'pnpm-workspace.yaml': this.#workspace(this.#origin), 'pnpm-lock.yaml': lockfile };
      return { project, files: await this.#packages.files(this.#origin, this.#chosen(lockfile)) };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  #manifest(packages: [string, string][]): string {
    const node = this.#node === undefined ? {} : { node: `runtime:${this.#node}` };
    return JSON.stringify({ private: true, dependencies: { ...node, ...Object.fromEntries(packages) } });
  }

  #workspace(origin: string): string {
    // We choose the version of Node.js by hand, and a security release must not wait.
    const settings = this.#settings.trimEnd().replace(/^minimumReleaseAgeExclude:$/m, '$&\n  - node');
    return `${settings}\nregistries:\n  '@gunesis-game': ${origin}/npm/\n`;
  }

  /** The versions of our own packages that pnpm chose, also of the packages that apps depend on. */
  #chosen(lockfile: string): Map<string, string[]> {
    const chosen = new Map<string, string[]>();
    const [packages] = lockfile.split('\nsnapshots:');
    for (const [, name, version] of packages.matchAll(/^ {2}'(@gunesis-game\/[^@']+)@([^']+)':$/gm)) chosen.set(name, [...chosen.get(name) ?? [], version]);
    return chosen;
  }
}
