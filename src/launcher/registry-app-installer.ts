import type { AppFolders } from './app-folders.ts';
import type { InstalledApp } from './installed-app.ts';
import type { ListedApp } from './listed-app.ts';
import type { PnpmInstaller } from './pnpm-installer.ts';
import type { RegistryFiles } from './registry-files.ts';
import type { RegistryRelease } from './registry-release.ts';

/** Adapts native pnpm installations to the existing application runner. */
export class RegistryAppInstaller {
  readonly #files: Pick<RegistryFiles, 'lockfile' | 'catalogue'>;
  readonly #pnpm: Pick<PnpmInstaller, 'install'> & { clean?: () => Promise<void> };
  readonly #folders: Pick<AppFolders, 'of'>;

  readonly #installed = new Map<string, { key: string; folder: string; entry: string }>();
  #catalogue?: Promise<RegistryRelease[]>;

  constructor(files: Pick<RegistryFiles, 'lockfile' | 'catalogue'>, pnpm: Pick<PnpmInstaller, 'install'> & { clean?: () => Promise<void> }, folders: Pick<AppFolders, 'of'>) {
    this.#files = files;
    this.#pnpm = pnpm;
    this.#folders = folders;
  }

  async install(app: ListedApp): Promise<InstalledApp> {
    const release = (await (this.#catalogue ??= this.#files.catalogue())).find(r => r.name === app.package && r.version === app.version);
    if (!release) throw new Error('No approved registry release');
    // The existing authenticated page remains authoritative for app wiring and host assignment.
    if (app.package !== release.name || app.version !== release.version || app.package !== '@gunesis-game/' + app.name) throw new Error('Registry release differs from approved app');
    const previous = this.#installed.get(app.name);
    const key = JSON.stringify([release.version, release.lockSha256, release.entry, release.integrity]);
    const installed = previous?.key === key ? previous : { ...await this.#pnpm.install(release, await this.#files.lockfile(release)), key };
    this.#installed.set(app.name, installed);
    return { ...app, folder: installed.folder, entry: installed.entry, folders: this.#folders.of(app) };
  }

  /** Never delete a directory while an earlier process could still be using it. */
  async clean(_apps: readonly ListedApp[]): Promise<void> {
    this.#installed.clear();
    this.#catalogue = undefined;
    await this.#pnpm.clean?.();
  }

  /** Refresh once per update, not once per application. */
  refresh(): void { this.#catalogue = undefined; }
}
