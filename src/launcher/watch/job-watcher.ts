import type { FromWatch } from './from-watch.ts';
import type { ProgramList } from './program-list.ts';
import type { WindowsJob } from './windows-job.ts';

/** Ends every program that runs because of an app and is not on its list, and says whether any other one runs. */
export class JobWatcher {
  readonly #job: WindowsJob;
  readonly #processId: number;
  readonly #named: ProgramList;
  readonly #system: ProgramList;
  readonly #tell: (message: FromWatch) => void;
  /** What is known of the processes that run. */
  readonly #known = new Map<number, 'named' | 'system' | 'foreign'>();
  /** How often it looks at what runs, because Windows does not promise that every report arrives. */
  readonly #interval = 200;
  /** An app that starts one program after another is busy in between too. */
  readonly #quiet = 1000;
  #busy = false;
  /** When a program of the app ran last. */
  #last = 0;
  #looked = 0;
  #ended = false;

  /** Takes the ID of the app's process, the programs that its author named, and those that Windows starts by itself. */
  constructor(job: WindowsJob, processId: number, named: ProgramList, system: ProgramList, tell: (message: FromWatch) => void) {
    this.#job = job;
    this.#processId = processId;
    this.#named = named;
    this.#system = system;
    this.#tell = tell;
  }

  /** Watches until `end` is called, and then ends what is left. */
  async run(): Promise<void> {
    this.#job.hold(this.#processId);
    this.#tell({ type: 'watching' });
    while (!this.#ended) {
      let started = this.#job.next(this.#interval);
      while (started !== undefined) {
        if (started !== 0 && started !== this.#processId) this.#started(started);
        // During a build there can always be a next one.
        if (Date.now() - this.#looked >= this.#interval) break;
        started = this.#job.next(0);
      }
      if (Date.now() - this.#looked >= this.#interval) this.#look();
      // For the messages of the launcher.
      await new Promise((resolve) => setImmediate(resolve));
    }
    await this.#clear();
  }

  end(): void {
    this.#ended = true;
  }

  #started(processId: number): void {
    const before = this.#known.get(processId);
    // Again, also if it is known, because Windows uses the ID of a process that has ended for another one.
    if (this.#check(processId) === undefined && before === undefined) this.#tell({ type: 'unknown' });
    if (this.#known.get(processId) === 'named') this.#ran();
  }

  #look(): void {
    this.#looked = Date.now();
    const running = this.#job.running().filter((id) => id !== this.#processId);
    for (const id of this.#known.keys()) if (!running.includes(id)) this.#known.delete(id);
    // One that cannot be read yet counts as a program of the app, and is tried again.
    if (running.map((id) => this.#known.get(id) ?? this.#check(id)).some((kind) => kind === undefined || kind === 'named')) this.#ran();
    else if (this.#busy && Date.now() - this.#last >= this.#quiet) this.#tell({ type: 'busy', busy: this.#busy = false });
  }

  #ran(): void {
    this.#last = Date.now();
    if (!this.#busy) this.#tell({ type: 'busy', busy: this.#busy = true });
  }

  /** Returns undefined if the process has ended, or cannot be read. */
  #check(processId: number): 'named' | 'system' | 'foreign' | undefined {
    let kind: 'named' | 'system' | 'foreign' = 'foreign';
    const path = this.#job.check(processId, (found) => {
      kind = this.#system.has(found) ? 'system' : this.#named.has(found) ? 'named' : 'foreign';
      return kind !== 'foreign';
    });
    if (path === undefined) return undefined;
    this.#known.set(processId, kind);
    if (kind === 'foreign') this.#tell({ type: 'foreign', path });
    return kind;
  }

  async #clear(): Promise<void> {
    const paths: string[] = [];
    for (const id of this.#job.running()) {
      if (id === this.#processId) continue;
      const path = this.#job.check(id, () => true);
      if (path !== undefined && !this.#system.has(path)) paths.push(path);
    }
    this.#job.end();
    if (paths.length > 0) this.#tell({ type: 'left', paths });
    // Windows needs a moment, and keeps the files of a program until then.
    for (let tries = 0; tries < 100 && this.#job.running().length > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
