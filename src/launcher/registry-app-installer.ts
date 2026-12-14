import type { AppFolders } from './app-folders.ts';
import type { InstalledApp } from './installed-app.ts';
import type { ListedApp } from './listed-app.ts';
import type { PnpmInstaller } from './pnpm-installer.ts';
import type { RegistryFiles } from './registry-files.ts';
import type { RegistryRelease } from './registry-release.ts';

/** Adapts native pnpm installations to the existing application runner. */
export class RegistryAppInstaller {
  readonly #files: Pick<RegistryFiles, 'lockfile'>;
  readonly #pnpm: Pick<PnpmInstaller, 'install'>;
  readonly #folders: Pick<AppFolders, 'of'>;

  constructor(files: Pick<RegistryFiles, 'lockfile'>, pnpm: Pick<PnpmInstaller, 'install'>, folders: Pick<AppFolders, 'of'>) {
    this.#files = files;
    this.#pnpm = pnpm;
    this.#folders = folders;
  }

  async install(app: ListedApp, release: RegistryRelease): Promise<InstalledApp> {
    // The existing authenticated page remains authoritative for app wiring and host assignment.
    if (app.package !== release.name || app.version !== release.version || app.package !== '@gunesis-game/' + app.name) throw new Error('Registry release differs from approved app');
    const installed = await this.#pnpm.install(release, await this.#files.lockfile(release));
    return { ...app, ...installed, folders: this.#folders.of(app) };
  }
}
