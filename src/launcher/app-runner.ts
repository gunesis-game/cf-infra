import type { AppProcess } from './app-process.ts';
import type { InstalledApp } from './installed-app.ts';

/** The apps that run on this computer, each in one process. */
export class AppRunner {
  readonly processes = new Map<string, AppProcess>();
  readonly #create: (app: InstalledApp, after: Promise<void>) => AppProcess;
  /** Resolves when no earlier process of the store runs any more. Two would write to the same files. */
  #storeEnded = Promise.resolve();

  /** Takes what makes the process of an app, which may only start after the given moment. */
  constructor(create: (app: InstalledApp, after: Promise<void>) => AppProcess) {
    this.#create = create;
  }

  /** The process of the app that keeps the data of all apps, if it is on this computer. */
  get store(): AppProcess | undefined {
    return this.processes.values().find(({ app }) => app.wiring.stateStore !== undefined);
  }

  /** Runs this app, instead of an earlier version of it. */
  run(app: InstalledApp): void {
    const earlier = this.processes.get(app.name);
    if (JSON.stringify(earlier?.app) === JSON.stringify(app)) return;
    const isStore = app.wiring.stateStore !== undefined;
    // Another package can become the store.
    const other = isStore ? this.store : undefined;
    if (other !== undefined && other !== earlier) this.#end(other);
    if (earlier !== undefined) this.#end(earlier);
    this.processes.set(app.name, this.#create(app, isStore ? this.#storeEnded : Promise.resolve()));
  }

  /** Ends the apps that have none of these names. */
  keepOnly(names: ReadonlySet<string>): void {
    for (const [name, process] of this.processes) if (!names.has(name)) this.#end(process);
  }

  stop(): void {
    for (const process of this.processes.values()) process.stop();
  }

  #end(process: AppProcess): void {
    this.processes.delete(process.app.name);
    const ended = process.retire();
    if (process.app.wiring.stateStore !== undefined) this.#storeEnded = ended;
  }
}
