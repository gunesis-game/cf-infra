import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { FromCopy } from './copy/from-copy.ts';
import type { ToCopy } from './copy/to-copy.ts';
import { ShareFailure } from './share-failure.ts';

/**
 * Copies one file from or to another computer in a process of its own, because the WebRTC library is native code that
 * reads what others on the internet send. It can use the network and that one file, and never has a token.
 */
export class CopyProcess {
  /** What the other side needs to connect. */
  readonly description: Promise<string>;
  /** Resolves when the whole file was copied. */
  readonly done: Promise<void>;
  readonly #child: ChildProcess;
  readonly #ended = Promise.withResolvers<void>();

  /** Takes the folder with the launcher's own modules, and the one in it that starts the process. */
  constructor(codeDir: string, main: string, start: ToCopy & { type: 'start' }) {
    const allowed = [`--allow-fs-read=${codeDir}`, `--allow-fs-read=${start.project}`, `--allow-fs-${start.remote === undefined ? 'write' : 'read'}=${start.path}`];
    const child = this.#child = fork(main, {
      cwd: codeDir,
      env: {},
      execArgv: ['--permission', ...allowed, '--allow-addons', '--allow-net', '--disable-sigusr1', '--disable-warning=ExperimentalWarning', '--disable-warning=SecurityWarning'],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    } as Parameters<typeof fork>[2]);
    const [description, done] = [Promise.withResolvers<string>(), Promise.withResolvers<void>()];
    [this.description, this.done] = [description.promise, done.promise];
    const fail = (error: Error): void => {
      description.reject(error);
      done.reject(error);
    };
    // Who uses this may only wait for one of them.
    for (const promise of [this.description, this.done]) promise.catch(() => {});
    let problems = '';
    child.stderr!.on('data', (text) => problems = `${problems}${text}`.slice(-2000));
    child.on('message', (message: FromCopy) => {
      if (message.type === 'description') description.resolve(message.sdp);
      else if (message.type === 'done') done.resolve();
      else fail(message.reason ? new ShareFailure(message.reason, message.message) : Object.assign(new Error(message.message), { code: message.code }));
    });
    const end = (error: Error): void => {
      fail(error);
      this.#ended.resolve();
    };
    child.on('error', end);
    child.on('close', () => end(new Error(`the process that copies stopped: ${problems.trim()}`)));
    this.tell(start);
  }

  tell(message: ToCopy): void {
    if (this.#child.connected) this.#child.send(message, () => {});
  }

  /** Resolves when the process has ended, because Windows does not remove a file that it has open. */
  async stop(): Promise<void> {
    this.#child.kill('SIGKILL');
    await this.#ended.promise;
  }
}
