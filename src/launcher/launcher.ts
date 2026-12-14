import type { LauncherBackend } from './launcher-backend.ts';
import type { AppProcess } from './app-process.ts';
import type { AppRunner } from './app-runner.ts';
import type { ComputerKey } from './computer-key.ts';
import type { LauncherActions } from './launcher-actions.ts';
import type { LogFile } from './log-file.ts';
import type { PageFiles } from './page-files.ts';
import type { RelayReceiver } from './relay-receiver.ts';
import type { SignIn } from './sign-in.ts';

/** Coordinates updates without replacing running applications on failure. */
export class Launcher implements LauncherActions {
  problems: string[] = [];
  readonly #signIn: SignIn;
  readonly #files: PageFiles;
  readonly #apps: LauncherBackend;
  readonly #runner: AppRunner;
  readonly #receiver: RelayReceiver;
  readonly #key: ComputerKey;
  readonly #stop: () => void;
  readonly #log: LogFile;
  #updating: Promise<void> | undefined;
  #again = false;

  constructor(
    signIn: SignIn,
    files: PageFiles,
    apps: LauncherBackend,
    runner: AppRunner,
    receiver: RelayReceiver,
    key: ComputerKey,
    stop: () => void,
    log: LogFile,
  ) {
    this.#signIn = signIn;
    this.#files = files;
    this.#apps = apps;
    this.#runner = runner;
    this.#receiver = receiver;
    this.#key = key;
    this.#stop = stop;
    this.#log = log;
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
    if (await this.#signIn.identity() === undefined || !await this.#apps.ready()) return;
    const list = await this.#files.list();
    const problems: string[] = [];
    const program = await this.#apps.update(list).catch((error: Error) => {
      // The apps can still run with what is there.
      this.#log.line(`the launcher: ${error.stack}`);
      problems.push(`The launcher could not be updated: ${error.message}`);
    });
    // Only before any app runs, because it ends what the user is doing. Otherwise the next start uses it.
    if (program !== undefined && this.#apps.restart && this.processes.size === 0) return this.#apps.restart(program);
    this.#apps.installer.refresh?.();
    const apps = list.apps.filter(({ computer }) => computer === undefined || computer === this.computer);
    if (this.processes.size === 0) {
      await this.#apps.installer.clean(apps);
      if (program === undefined && problems.length === 0) this.#apps.cleanRuntime?.(list.node);
    }
    for (const app of apps) {
      try {
        this.#runner.run(await this.#apps.installer.install(app));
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
}
