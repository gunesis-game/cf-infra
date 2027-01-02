import type { AppProcess } from './app-process.ts';
import type { InstalledApp } from './installed-app.ts';
import type { ProcessEvents } from './process-events.ts';

/** The apps that run on this computer. Each has at most one process at a time, also while it is updated. */
export class AppRunner {
  readonly processes = new Map<string, AppProcess>();
  /** What replaces an app that is working once it is done, by its name. Undefined for an app that is only removed. */
  readonly waiting = new Map<string, InstalledApp | undefined>();
  readonly #create: (app: InstalledApp, events: Omit<ProcessEvents, 'started'>, after: Promise<void>) => AppProcess;
  readonly #changed: () => void;
  /** Resolves when the earlier process of the app with that name has ended. */
  readonly #ended = new Map<string, Promise<void>>();

  /** Takes what makes the process of an app, which may only start after the given moment, and what to call when an app that was working is replaced or removed. */
  constructor(create: (app: InstalledApp, events: Omit<ProcessEvents, 'started'>, after: Promise<void>) => AppProcess, changed: () => void) {
    this.#create = create;
    this.#changed = changed;
  }

  /** Runs this app, instead of an earlier version of it, or once that is not working any more. */
  run(app: InstalledApp): void {
    const earlier = this.processes.get(app.name);
    this.waiting.delete(app.name);
    if (JSON.stringify(earlier?.app) === JSON.stringify(app)) return;
    if (earlier?.busy) this.waiting.set(app.name, app);
    else this.#replace(app.name, app);
  }

  /** Ends the apps that have none of these names, each once it is not working any more. */
  keepOnly(names: ReadonlySet<string>): void {
    for (const [name, process] of this.processes) {
      if (names.has(name)) continue;
      if (process.busy) this.waiting.set(name, undefined);
      else this.#replace(name, undefined);
    }
  }

  /** Stops every app as planned, also earlier versions that are still stopping. Resolves when all have ended. */
  async stop(): Promise<void> {
    this.waiting.clear();
    for (const process of this.processes.values()) this.#end(process);
    await this.ended();
  }

  /** Resolves when every earlier version that was replaced or removed until now has ended. */
  async ended(): Promise<void> {
    await Promise.all(this.#ended.values());
  }

  /** Without a next one, the app is removed. */
  #replace(name: string, next: InstalledApp | undefined): void {
    this.waiting.delete(name);
    const earlier = this.processes.get(name);
    if (earlier !== undefined) this.#end(earlier);
    if (next === undefined) {
      this.processes.delete(name);
      return;
    }
    const process: AppProcess = this.#create(next, {
      idle: () => {
        if (this.processes.get(name) !== process || !this.waiting.has(name)) return;
        this.#replace(name, this.waiting.get(name));
        this.#changed();
      },
      broken: () => {
        if (this.processes.get(name) !== process) return;
        this.#replace(name, this.waiting.has(name) ? this.waiting.get(name) : next);
        this.#changed();
      },
    }, this.#ended.get(name) ?? Promise.resolve());
    this.processes.set(name, process);
  }

  #end(process: AppProcess): void {
    this.#ended.set(process.app.name, process.retire());
  }
}
