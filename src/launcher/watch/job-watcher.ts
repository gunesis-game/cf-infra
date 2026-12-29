import type { FromWatch } from './from-watch.ts';
import type { ProgramList } from './program-list.ts';
import type { WatchedProcess } from './watched-process.ts';
import type { WindowsJob } from './windows-job.ts';
import type { WindowsProcess } from './windows-process.ts';
import type { WindowsProcesses } from './windows-processes.ts';

/**
 * Ends every program that runs because of an app and is not on its list, and says whether any other one runs. The job
 * reports most of them. It does not have programs from the Microsoft Store, so this also looks for processes whose
 * parent is known.
 */
export class JobWatcher {
  readonly #job: WindowsJob;
  readonly #processes: WindowsProcesses;
  readonly #processId: number;
  readonly #named: ProgramList;
  readonly #system: ProgramList;
  readonly #tell: (message: FromWatch) => void;
  /** Each stays open until a look after its end, so that its ID stays its own until its children are found. */
  readonly #known = new Map<number, WatchedProcess>();
  /** How often it looks at what runs, because Windows does not promise that every report arrives. */
  readonly #interval = 1000;
  /** The same while a program of the app runs, to see when it is done. */
  readonly #working = 200;
  /** How often it looks while the app or its programs do something. The first process of a Store program can end after 30 ms. */
  readonly #short = 15;
  /** How long it goes on with that, because a process can appear just after the last thing that was done to start it. */
  readonly #after = 100;
  /** An app that starts one program after another is busy in between too. */
  readonly #quiet = 1000;
  #busy = false;
  /** When a program of the app ran last. */
  #last = 0;
  #looked = 0;
  #activity = '';
  #active = 0;
  #ended = false;

  /** Takes the ID of the app's process, the programs that its author named, and those that Windows starts by itself. */
  constructor(job: WindowsJob, processes: WindowsProcesses, processId: number, named: ProgramList, system: ProgramList, tell: (message: FromWatch) => void) {
    this.#job = job;
    this.#processes = processes;
    this.#processId = processId;
    this.#named = named;
    this.#system = system;
    this.#tell = tell;
  }

  /** Watches until `end` is called, and then ends what is left. */
  async run(): Promise<void> {
    this.#job.hold(this.#processId);
    const app = this.#processes.open(this.#processId);
    if (app === undefined) throw new Error('Windows refused the process of the app');
    this.#known.set(app.id, { process: app, outside: false, kind: 'app' });
    this.#tell({ type: 'watching' });
    while (!this.#ended) {
      let started = this.#job.next(this.#short);
      while (started !== undefined) {
        if (started !== 0) this.#started(started);
        // During a build there can always be a next one.
        if (this.#due()) break;
        started = this.#job.next(0);
      }
      if (this.#due()) this.#look();
      // For the messages of the launcher.
      await new Promise((resolve) => setImmediate(resolve));
    }
    await this.#clear();
  }

  end(): void {
    this.#ended = true;
  }

  #due(): boolean {
    const now = Date.now();
    if (now - this.#looked < this.#short) return false;
    const activity = this.#job.activity();
    if (activity !== this.#activity || [...this.#known.values()].some(({ outside }) => outside)) this.#active = now;
    this.#activity = activity;
    return now - this.#active < this.#after || now - this.#looked >= (this.#busy ? this.#working : this.#interval);
  }

  #started(processId: number): void {
    const found = this.#known.get(processId) ?? this.#inJob(processId);
    if (found === undefined) this.#tell({ type: 'unknown' });
    else this.#check(found);
  }

  #look(): void {
    const ended = [...this.#known.values()].filter(({ process, kind }) => kind !== 'app' && process.ended);
    // One that cannot be opened counts as a program of the app, and is tried again.
    let working = false;
    for (const id of this.#job.running()) if (!this.#known.has(id) && this.#inJob(id) === undefined) working = true;
    this.#findChildren();
    for (const known of this.#known.values()) {
      this.#check(known);
      if (known.kind === undefined) working = true;
      if (known.kind === 'named' && !ended.includes(known)) working = true;
    }
    for (const { process } of ended) {
      this.#known.delete(process.id);
      process.close();
    }
    if (working) this.#ran();
    else if (this.#busy && Date.now() - this.#last >= this.#quiet) this.#tell({ type: 'busy', busy: this.#busy = false });
    this.#looked = Date.now();
  }

  #ran(): void {
    this.#last = Date.now();
    if (!this.#busy) this.#tell({ type: 'busy', busy: this.#busy = true });
  }

  #inJob(processId: number): WatchedProcess | undefined {
    const process = this.#processes.open(processId);
    if (process === undefined) return undefined;
    if (this.#job.has(process)) return this.#add(process, false);
    process.close();
    return undefined;
  }

  /** Children of children too, in whatever order Windows lists them. */
  #findChildren(): void {
    const parents = this.#processes.parents();
    for (let found = true; found;) {
      found = false;
      for (const [id, parent] of parents) {
        if (this.#known.has(id) || !this.#known.has(parent)) continue;
        parents.delete(id);
        const process = this.#processes.open(id);
        if (process === undefined) continue;
        // The ID can have a new owner since the list was made. And a parent can have the ID of an earlier one, whose children are older.
        const starter = this.#known.get(process.parent);
        if (starter !== undefined && process.created >= starter.process.created) {
          this.#add(process, !this.#job.has(process));
          found = true;
        } else process.close();
      }
    }
  }

  #add(process: WindowsProcess, outside: boolean): WatchedProcess {
    const added: WatchedProcess = { process, outside };
    this.#known.set(process.id, added);
    return added;
  }

  /** Reads which program it is, if that is not known yet, and ends it if it may not run. */
  #check(known: WatchedProcess): void {
    if (known.kind !== undefined) return;
    const { path, ended } = known.process;
    if (path !== undefined) {
      known.kind = this.#system.has(path) ? 'system' : this.#named.has(path) ? 'named' : 'foreign';
      if (known.kind === 'named') this.#ran();
      if (known.kind !== 'foreign') return;
      known.process.end();
      this.#tell({ type: 'foreign', path });
    } else if (ended) {
      known.kind = 'gone';
      this.#tell({ type: 'unknown' });
    }
  }

  async #clear(): Promise<void> {
    this.#look();
    const paths: string[] = [];
    for (const { process, kind } of this.#known.values()) {
      if (kind !== 'named' || process.ended) continue;
      const path = process.path;
      if (path !== undefined) paths.push(path);
    }
    this.#job.end();
    if (paths.length > 0) this.#tell({ type: 'left', paths });
    // Windows needs a moment, and keeps the files of a program until then. What is outside can start another one meanwhile.
    for (let tries = 0; tries < 100; tries++) {
      const outside = [...this.#known.values()].filter((known) => known.outside);
      for (const { process } of outside) process.end();
      if (outside.length === 0 && this.#job.running().length === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
      this.#look();
    }
  }
}
