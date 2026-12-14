import { join } from 'node:path';
import type { AppFolders } from './app-folders.ts';
import type { AppList } from './app-list.ts';
import type { AppProcess } from './app-process.ts';
import type { AppRunner } from './app-runner.ts';
import type { ComputerKey } from './computer-key.ts';
import type { Installer } from './installer.ts';
import type { LauncherActions } from './launcher-actions.ts';
import type { LogFile } from './log-file.ts';
import type { PageFiles } from './page-files.ts';
import type { QuestionAnswerer } from './question-answerer.ts';
import type { SignIn } from './sign-in.ts';

/** Keeps the apps, Node.js and itself up to date. */
export class Launcher implements LauncherActions {
  problems: string[] = [];
  readonly #signIn: SignIn;
  readonly #files: PageFiles;
  readonly #installer: Installer;
  readonly #folders: AppFolders;
  readonly #runner: AppRunner;
  readonly #answerer: QuestionAnswerer;
  readonly #key: ComputerKey;
  /** Absent if the launcher was just restarted, so that it can never do that without end. */
  readonly #restart: ((folder: string) => void) | undefined;
  readonly #stop: () => void;
  readonly #log: LogFile;
  /** The package that this launcher is, and the name of the project that it runs from. */
  readonly #itself: { readonly name: string; readonly version: string };
  readonly #own: string;
  #updating: Promise<void> | undefined;
  #again = false;
  /** pnpm first waits for every other pnpm of the user, so nobody waits for this except the next update. */
  #cleaning: Promise<void> | undefined;

  constructor(
    signIn: SignIn,
    files: PageFiles,
    installer: Installer,
    folders: AppFolders,
    runner: AppRunner,
    answerer: QuestionAnswerer,
    key: ComputerKey,
    restart: ((folder: string) => void) | undefined,
    stop: () => void,
    log: LogFile,
    itself: { readonly name: string; readonly version: string },
    own: string,
  ) {
    this.#signIn = signIn;
    this.#files = files;
    this.#installer = installer;
    this.#folders = folders;
    this.#runner = runner;
    this.#answerer = answerer;
    this.#key = key;
    this.#restart = restart;
    this.#stop = stop;
    this.#log = log;
    this.#itself = itself;
    this.#own = own;
  }

  get busy(): boolean {
    return this.#updating !== undefined;
  }

  get processes(): ReadonlyMap<string, AppProcess> {
    return this.#runner.processes;
  }

  get computer(): string {
    return this.#key.public();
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
    this.#stop();
  }

  async #update(): Promise<void> {
    if (await this.#signIn.identity() === undefined) return;
    const list = await this.#files.list();
    await this.#cleaning;
    const name = await this.#installer.install(list.project);
    const folder = this.#installer.folder(name);
    const first = this.processes.size === 0;
    // Only before any app runs, because it ends what the user is doing. Otherwise the next start uses it.
    if (first && this.#restart !== undefined && this.#outdated(list)) return this.#restart(folder);
    const apps = list.apps.filter(({ computer }) => computer === undefined || computer === this.computer);
    for (const app of apps) {
      this.#runner.run({ ...app, folder, entry: join(folder, 'node_modules', app.package, app.entry), folders: this.#folders.of(app) });
    }
    this.#runner.keepOnly(new Set(apps.map(({ name }) => name)));
    this.#answerer.update(list.apps);
    this.problems = [];
    if (first) this.#cleaning = this.#installer.clean([name, this.#own]).catch((error: Error) => this.#log.line(`cleaning: ${error.message}`));
  }

  /** Whether the project has another launcher or another Node.js than the ones that run now. */
  #outdated({ project }: AppList): boolean {
    const { dependencies } = JSON.parse(project['package.json']);
    const node = dependencies.node ?? `runtime:${process.versions.node}`;
    return dependencies[this.#itself.name] !== this.#itself.version || node !== `runtime:${process.versions.node}`;
  }
}
