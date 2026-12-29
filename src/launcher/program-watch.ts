import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { FromWatch } from './watch/from-watch.ts';
import type { ToWatch } from './watch/to-watch.ts';

/**
 * Watches the programs of one process of an app, in a process of its own, because it calls Windows with `node:ffi`,
 * which is experimental. It ends every program that the author did not name. If it ends, the app and its programs do too.
 */
export class ProgramWatch {
  /** Resolves when it sees everything that the app starts. */
  readonly watching: Promise<void>;
  /** Resolves when it has ended, and with it everything of the app. Then the text says why, if nobody asked for that. */
  readonly ended: Promise<string | undefined>;
  readonly #child: ChildProcess;
  #asked = false;

  /** Takes the module that starts the process, and what to call with each message except the first. */
  constructor(main: string, start: ToWatch & { type: 'start' }, receive: (message: FromWatch) => void) {
    const child = this.#child = fork(main, {
      // Windows finds its own library without anything from the user.
      env: {},
      execArgv: ['--disable-sigusr1', '--disable-warning=ExperimentalWarning'],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    } as Parameters<typeof fork>[2]);
    const [watching, ended] = [Promise.withResolvers<void>(), Promise.withResolvers<string | undefined>()];
    [this.watching, this.ended] = [watching.promise, ended.promise];
    let problems = '';
    child.stderr!.on('data', (text) => problems = `${problems}${text}`.slice(-2000));
    child.on('error', (error) => problems = error.message);
    child.on('message', (message: FromWatch) => message.type === 'watching' ? watching.resolve() : receive(message));
    child.on('close', () => {
      const reason = problems.trim() || 'the process that watches them stopped';
      watching.reject(new Error(reason));
      ended.resolve(this.#asked ? undefined : reason);
    });
    watching.promise.catch(() => {});
    this.#tell(start);
  }

  /** The app has ended, so this ends what is left of it. */
  end(): void {
    if (this.#asked) return;
    this.#asked = true;
    this.#tell({ type: 'end' });
    // Then Windows ends what is left.
    const late = setTimeout(() => this.#child.kill('SIGKILL'), 5000);
    void this.ended.then(() => clearTimeout(late));
  }

  #tell(message: ToWatch): void {
    if (this.#child.connected) this.#child.send(message, () => {});
  }
}
