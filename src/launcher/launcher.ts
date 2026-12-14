import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AppInstaller } from './app-installer.ts';
import type { AppList } from './app-list.ts';
import type { AppProcess } from './app-process.ts';
import type { AppRunner } from './app-runner.ts';
import type { ComputerKey } from './computer-key.ts';
import type { HomeFolder } from './home-folder.ts';
import type { LauncherActions } from './launcher-actions.ts';
import type { LogFile } from './log-file.ts';
import type { NodeInstaller } from './node-installer.ts';
import type { PageFiles } from './page-files.ts';
import type { RelayReceiver } from './relay-receiver.ts';
import type { SignIn } from './sign-in.ts';

/** Keeps the apps, Node.js and itself up to date. */
export class Launcher implements LauncherActions {
  problems: string[] = [];
  readonly #home: HomeFolder;
  readonly #signIn: SignIn;
  readonly #files: PageFiles;
  readonly #apps: Pick<AppInstaller, 'install'> & { clean: (apps: AppList['apps']) => void | Promise<void>; refresh?: () => void };
  readonly #node: NodeInstaller | undefined;
  readonly #runner: AppRunner;
  readonly #receiver: RelayReceiver;
  readonly #key: ComputerKey;
  /** Absent if the launcher was just restarted, so that it can never do that without end. */
  readonly #restart: ((program: string) => void) | undefined;
  readonly #stop: () => void;
  readonly #log: LogFile;
  readonly #file = 'launcher.mjs';
  readonly #nativeUpdate?: () => Promise<void>;
  #updating: Promise<void> | undefined;
  #again = false;

  constructor(
    home: HomeFolder,
    signIn: SignIn,
    files: PageFiles,
    apps: Pick<AppInstaller, 'install'> & { clean: (apps: AppList['apps']) => void | Promise<void>; refresh?: () => void },
    node: NodeInstaller | undefined,
    runner: AppRunner,
    receiver: RelayReceiver,
    key: ComputerKey,
    restart: ((program: string) => void) | undefined,
    stop: () => void,
    log: LogFile,
    nativeUpdate?: () => Promise<void>,
  ) {
    this.#home = home;
    this.#signIn = signIn;
    this.#files = files;
    this.#apps = apps;
    this.#node = node;
    this.#runner = runner;
    this.#receiver = receiver;
    this.#key = key;
    this.#restart = restart;
    this.#stop = stop;
    this.#log = log;
    this.#nativeUpdate = nativeUpdate;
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
    const problems: string[] = [];
    const program = await (this.#nativeUpdate ? this.#nativeUpdate().then(() => undefined) : this.#updateItself(list)).catch((error: Error) => {
      // The apps can still run with what is there.
      this.#log.line(`the launcher: ${error.stack}`);
      problems.push(`The launcher could not be updated: ${error.message}`);
    });
    // Only before any app runs, because it ends what the user is doing. Otherwise the next start uses it.
    if (program !== undefined && this.#restart && this.processes.size === 0) return this.#restart(program);
    this.#apps.refresh?.();
    const apps = list.apps.filter(({ computer }) => computer === undefined || computer === this.computer);
    if (this.processes.size === 0) {
      await this.#apps.clean(apps);
      if (program === undefined && problems.length === 0) this.#node?.clean(list.node);
    }
    for (const app of apps) {
      try {
        this.#runner.run(await this.#apps.install(app));
      } catch (error) {
        // An earlier version keeps running.
        this.#log.line(`${app.name}: ${(error as Error).stack}`);
        problems.push(`${app.name} could not be updated: ${(error as Error).message}`);
      }
    }
    this.#runner.keepOnly(new Set(apps.map(({ name }) => name)));
    this.#receiver.update(list.apps);
    this.problems = problems;
  }

  /** Returns the Node.js to start the new launcher with, or undefined if nothing changed. */
  async #updateItself({ node, launcher }: AppList): Promise<string | undefined> {
    if (!this.#node) return undefined;
    const current = createHash('sha256').update(readFileSync(this.#home.in(this.#file))).digest('hex') === launcher.sha256;
    const program = await this.#node.install(node);
    if (current && process.versions.node === node.version) return undefined;
    if (!current) {
      this.#home.write(this.#file, await this.#files.file(launcher.file, launcher.sha256));
      this.#log.line(`the launcher is updated to ${launcher.file}`);
    }
    return program;
  }
}
