import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AppInstaller } from './app-installer.ts';
import type { AppList } from './app-list.ts';
import { AppProcess } from './app-process.ts';
import type { HomeFolder } from './home-folder.ts';
import type { InstalledApp } from './installed-app.ts';
import type { LauncherActions } from './launcher-actions.ts';
import type { LogFile } from './log-file.ts';
import type { NodeInstaller } from './node-installer.ts';
import type { PageFiles } from './page-files.ts';
import type { SignIn } from './sign-in.ts';

/** Keeps the apps, Node.js and itself up to date, and the apps running. */
export class Launcher implements LauncherActions {
  readonly processes = new Map<string, AppProcess>();
  problems: string[] = [];
  readonly #home: HomeFolder;
  readonly #signIn: SignIn;
  readonly #files: PageFiles;
  readonly #apps: AppInstaller;
  readonly #node: NodeInstaller;
  readonly #create: (app: InstalledApp) => AppProcess;
  /** Absent if the launcher was just restarted, so that it can never do that without end. */
  readonly #restart: ((program: string) => void) | undefined;
  readonly #stop: () => void;
  readonly #log: LogFile;
  readonly #file = 'launcher.mjs';
  #updating: Promise<void> | undefined;
  #again = false;

  constructor(
    home: HomeFolder,
    signIn: SignIn,
    files: PageFiles,
    apps: AppInstaller,
    node: NodeInstaller,
    create: (app: InstalledApp) => AppProcess,
    restart: ((program: string) => void) | undefined,
    stop: () => void,
    log: LogFile,
  ) {
    this.#home = home;
    this.#signIn = signIn;
    this.#files = files;
    this.#apps = apps;
    this.#node = node;
    this.#create = create;
    this.#restart = restart;
    this.#stop = stop;
    this.#log = log;
  }

  get busy(): boolean {
    return this.#updating !== undefined;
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

  stop(): void {
    for (const process of this.processes.values()) process.stop();
    this.#stop();
  }

  async #update(): Promise<void> {
    if (await this.#signIn.identity() === undefined) return;
    const list = await this.#files.list();
    const problems: string[] = [];
    const program = await this.#updateItself(list).catch((error: Error) => {
      // The apps can still run with what is there.
      this.#log.line(`the launcher: ${error.stack}`);
      problems.push(`The launcher could not be updated: ${error.message}`);
    });
    // Only before any app runs, because it ends what the user is doing. Otherwise the next start uses it.
    if (program !== undefined && this.#restart && this.processes.size === 0) return this.#restart(program);
    if (this.processes.size === 0) {
      this.#apps.clean(list.apps);
      if (program === undefined && problems.length === 0) this.#node.clean(list.node);
    }
    for (const app of list.apps) {
      try {
        this.#run(await this.#apps.install(app));
      } catch (error) {
        this.#log.line(`${app.name}: ${(error as Error).stack}`);
        problems.push(`${app.name} could not be updated: ${(error as Error).message}`);
      }
    }
    const names = new Set(list.apps.map(({ name }) => name));
    for (const [name, process] of this.processes) {
      if (names.has(name)) continue;
      this.processes.delete(name);
      process.retire();
    }
    this.problems = problems;
  }

  /** Returns the Node.js to start the new launcher with, or undefined if nothing changed. */
  async #updateItself({ node, launcher }: AppList): Promise<string | undefined> {
    const current = createHash('sha256').update(readFileSync(this.#home.in(this.#file))).digest('hex') === launcher.sha256;
    const program = await this.#node.install(node);
    if (current && process.versions.node === node.version) return undefined;
    if (!current) {
      this.#home.write(this.#file, await this.#files.file(launcher.file, launcher.sha256));
      this.#log.line(`the launcher is updated to ${launcher.file}`);
    }
    return program;
  }

  #run(app: InstalledApp): void {
    const running = this.processes.get(app.name);
    if (running?.app.folder === app.folder && running.app.pathUrl === app.pathUrl && running.app.takes.join() === app.takes.join()) return;
    this.processes.set(app.name, this.#create(app));
    running?.retire();
  }
}
