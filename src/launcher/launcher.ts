import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { AppFolders } from './app-folders.ts';
import type { AppList } from './app-list.ts';
import type { AppPackages } from './app-packages.ts';
import type { AppProcess } from './app-process.ts';
import type { AppRunner } from './app-runner.ts';
import type { InstalledApp } from './installed-app.ts';
import type { Installer } from './installer.ts';
import type { LauncherActions } from './launcher-actions.ts';
import type { LogFile } from './log-file.ts';
import type { PageFiles } from './page-files.ts';
import type { SignIn } from './sign-in.ts';
import type { Subscribers } from './subscribers.ts';

/** Keeps the apps, Node.js and itself up to date. */
export class Launcher implements LauncherActions {
  problems: string[] = [];
  readonly #signIn: SignIn;
  readonly #files: PageFiles;
  readonly #installer: Installer;
  readonly #packages: AppPackages;
  readonly #folders: AppFolders;
  readonly #runner: AppRunner;
  readonly #subscribers: Subscribers;
  readonly #restart: () => void;
  /** Whether the launcher was restarted already. Then only the user can do it again, so that it never goes on without end. */
  readonly #restarted: boolean;
  readonly #stop: () => void;
  readonly #log: LogFile;
  /** The package that this launcher is, and the folder that it runs from. */
  readonly #itself: { readonly name: string; readonly version: string };
  readonly #codeDir: string;
  #updating: Promise<void> | undefined;
  #again = false;
  /** Whether a newer launcher or Node.js is installed, which does not run yet. */
  #newer = false;
  /** The name of the last project for which earlier versions were removed. */
  #cleaned: string | undefined;
  /** pnpm first waits for every other pnpm of the user, so nobody waits for this except the next update. */
  #cleaning: Promise<void> | undefined;

  constructor(
    signIn: SignIn,
    files: PageFiles,
    installer: Installer,
    packages: AppPackages,
    folders: AppFolders,
    runner: AppRunner,
    subscribers: Subscribers,
    restart: () => void,
    restarted: boolean,
    stop: () => void,
    log: LogFile,
    itself: { readonly name: string; readonly version: string },
    codeDir: string,
  ) {
    this.#signIn = signIn;
    this.#files = files;
    this.#installer = installer;
    this.#packages = packages;
    this.#folders = folders;
    this.#runner = runner;
    this.#subscribers = subscribers;
    this.#restart = restart;
    this.#restarted = restarted;
    this.#stop = stop;
    this.#log = log;
    this.#itself = itself;
    this.#codeDir = codeDir;
  }

  get busy(): boolean {
    return this.#updating !== undefined;
  }

  get outdated(): boolean {
    return this.#newer;
  }

  get processes(): ReadonlyMap<string, AppProcess> {
    return this.#runner.processes;
  }

  get waiting(): ReadonlyMap<string, InstalledApp | undefined> {
    return this.#runner.waiting;
  }

  update(): void {
    if (this.#updating) {
      this.#again = true;
      return;
    }
    this.#updating = this.#update()
      .catch((error: Error) => {
        this.#log.line(`update: ${error.stack}`);
        this.problems = [`The apps could not be updated: ${error.message}`];
      })
      .finally(() => {
        this.#updating = undefined;
        if (!this.#again) return;
        this.#again = false;
        this.update();
      });
  }

  restart(): void {
    if (this.#newer) this.#restart();
  }

  stop(): void {
    this.#stop();
  }

  async #update(): Promise<void> {
    if (await this.#signIn.identity() === undefined) return;
    const list = await this.#files.list();
    await this.#cleaning;
    const project = await this.#installer.install(list.project);
    const { folder } = this.#installer;
    this.#newer = this.#differs(list);
    // Only before any app runs, because it ends what the user is doing. Otherwise the page has a button for it.
    if (this.processes.size === 0 && !this.#restarted) this.restart();
    for (const app of list.apps) {
      this.#runner.run({ ...app, folder, packages: this.#packages.of(folder, app.package), entry: join(folder, 'node_modules', app.package, app.entry), folders: this.#folders.of(app) });
    }
    this.#runner.keepOnly(new Set(list.apps.map(({ name }) => name)));
    this.#subscribers.update();
    this.problems = [];
    // Not while an earlier version of anything runs. The next update or start tries again.
    if (project === this.#cleaned || this.#newer || !this.#installed() || this.waiting.size > 0) return;
    this.#cleaning = this.#runner.ended().then(() => this.#installer.clean()).then(() => {
      this.#cleaned = project;
    }, (error: Error) => this.#log.line(`cleaning: ${error.message}`));
  }

  /** Whether this launcher runs from the project. The one of the bootstrap script has the same version in another folder. */
  #installed(): boolean {
    return realpathSync.native(join(this.#installer.folder, 'node_modules', this.#itself.name)) === this.#codeDir;
  }

  /** Whether the project has another launcher or another Node.js than the ones that run now. */
  #differs({ project }: AppList): boolean {
    const { dependencies } = JSON.parse(project['package.json']);
    const node = dependencies.node ?? `runtime:${process.versions.node}`;
    return dependencies[this.#itself.name] !== this.#itself.version || node !== `runtime:${process.versions.node}`;
  }
}
