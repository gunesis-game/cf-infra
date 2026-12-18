import type { AppProcess } from './app-process.ts';
import type { InstalledApp } from './installed-app.ts';

/** The apps that run on this computer. Each has at most one process at a time, also while it is updated. */
export class AppRunner {
  readonly processes = new Map<string, AppProcess>();
  readonly #create: (app: InstalledApp, after: Promise<void>) => AppProcess;
  /** Resolves when the earlier process of the app with that name has ended. */
  readonly #ended = new Map<string, Promise<void>>();

  /** Takes what makes the process of an app, which may only start after the given moment. */
  constructor(create: (app: InstalledApp, after: Promise<void>) => AppProcess) {
    this.#create = create;
  }

  /** Runs this app, instead of an earlier version of it. */
  run(app: InstalledApp): void {
    const earlier = this.processes.get(app.name);
    if (JSON.stringify(earlier?.app) === JSON.stringify(app)) return;
    if (earlier !== undefined) this.#end(earlier);
    this.processes.set(app.name, this.#create(app, this.#ended.get(app.name) ?? Promise.resolve()));
  }

  /** Ends the apps that have none of these names. */
  keepOnly(names: ReadonlySet<string>): void {
    for (const [name, process] of this.processes) {
      if (names.has(name)) continue;
      this.processes.delete(name);
      this.#end(process);
    }
  }

  /** Stops every app as planned, also earlier versions that are still stopping. Resolves when all have ended. */
  async stop(): Promise<void> {
    for (const process of this.processes.values()) this.#end(process);
    await Promise.all(this.#ended.values());
  }

  #end(process: AppProcess): void {
    this.#ended.set(process.app.name, process.retire());
  }
}
