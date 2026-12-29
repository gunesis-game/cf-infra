import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import type { AnswerTarget } from './answer-target.ts';
import type { AppAnswer } from './app-answer.ts';
import type { FromApp } from './app/from-app.ts';
import type { ToApp } from './app/to-app.ts';
import { UserFileRules } from './app/user-file-rules.ts';
import type { InstalledApp } from './installed-app.ts';
import type { LogFile } from './log-file.ts';
import type { RelayConnection } from './relay-connection.ts';
import type { SharedFiles } from './shared-files.ts';
import type { SignIn } from './sign-in.ts';
import type { UserFilesConnection } from './user-files-connection.ts';

/**
 * Runs one app in a process of its own, which can read the installed packages, use the folders that it needs, and
 * nothing else.
 * The process starts with the first request, and starts again after it stopped.
 */
export class AppProcess {
  readonly app: InstalledApp;
  readonly #codeDir: string;
  readonly #main: string;
  readonly #log: LogFile;
  readonly #relay: RelayConnection;
  readonly #files: UserFilesConnection;
  readonly #share: () => SharedFiles;
  readonly #signIn: SignIn;
  readonly #gracePeriod: number;
  readonly #rules = new UserFileRules();
  readonly #started: () => void;
  readonly #after: Promise<void>;
  readonly #answers = new Map<number, AppAnswer>();
  readonly #startLimit = 30_000;
  #process: Promise<ChildProcess> | undefined;
  #running: ChildProcess | undefined;
  /** Of the running process. Its offers end with it. */
  #shared: SharedFiles | undefined;
  #retiring: Promise<void> | undefined;
  /** What to call when the last request is done, and when `beforeStop` has settled, while the app stops. */
  #idle: (() => void) | undefined;
  #stopped: (() => void) | undefined;
  #count = 0;

  /**
   * Takes the folder with the launcher's own modules, the one in it that starts an app, what makes the shared files of
   * each process, the milliseconds that the app has for `beforeStop`, and what to call each time the process has started.
   * The process does not start before `after`. Requests wait for it.
   */
  constructor(app: InstalledApp, codeDir: string, main: string, log: LogFile, relay: RelayConnection, files: UserFilesConnection, share: () => SharedFiles, signIn: SignIn, gracePeriod: number, started: () => void, after: Promise<void>) {
    this.app = app;
    this.#codeDir = codeDir;
    this.#main = main;
    this.#log = log;
    this.#relay = relay;
    this.#files = files;
    this.#share = share;
    this.#signIn = signIn;
    this.#gracePeriod = gracePeriod;
    this.#started = started;
    this.#after = after;
  }

  /** Resolves when the browser has the whole answer. An app that is stopping gets no new requests or messages. */
  async handle(request: Omit<ToApp & { type: 'request' }, 'id' | 'type'>, response: AnswerTarget): Promise<void> {
    if (this.#retiring !== undefined) return this.#break({ response, done: () => {} });
    const id = ++this.#count;
    try {
      await new Promise<void>((resolve, reject) => {
        this.#answers.set(id, { response, done: resolve });
        response.on('close', () => {
          if (this.#answers.has(id) && !response.writableFinished) this.#tell({ type: 'cancel', id });
          resolve();
        });
        this.#start().then((child) => child.send({ ...request, type: 'request', id } satisfies ToApp, (error) => error && reject(error)), reject);
      });
    } finally {
      this.#answers.delete(id);
      if (this.#answers.size === 0) this.#idle?.();
    }
  }

  /**
   * Stops the app as planned: it gets no more requests or messages, and its instance gets `beforeStop`. The process
   * ends once that and the requests that it is working on are done, or once the grace period is over. Resolves when it
   * has ended. Calling it again returns the same promise.
   */
  retire(): Promise<void> {
    this.#retiring ??= this.#retire();
    return this.#retiring;
  }

  async #retire(): Promise<void> {
    // If requests wait for this too, they came first, so the process has started when this goes on.
    await this.#after;
    // Only a process that is ready takes messages.
    const child = await this.#process?.catch(() => undefined);
    if (child === undefined || this.#running !== child) return;
    const ended = new Promise<void>((resolve) => child.once('close', () => resolve()));
    const idle = this.#answers.size === 0 ? Promise.resolve() : new Promise<void>((resolve) => this.#idle = resolve);
    // Within the grace period too, because finding it out can take a request to the page.
    const identity = await Promise.race([this.#signIn.identity().catch(() => undefined), wait(this.#gracePeriod, undefined, { ref: false })]);
    let stopped: Promise<void> = Promise.resolve();
    if (identity === undefined) this.#log.line(`${this.app.name} stops without beforeStop(), because nobody is signed in`);
    else stopped = new Promise((resolve) => {
      this.#stopped = resolve;
      this.#tell({ type: 'stop', identity, gracePeriod: this.#gracePeriod });
    });
    const over = wait(this.#gracePeriod, 'over', { ref: false });
    if (await Promise.race([Promise.all([idle, stopped]), ended, over]) === 'over') {
      this.#log.line(`${this.app.name} is stopped, because it did not finish within the grace period of ${this.#gracePeriod} ms`);
    }
    child.kill('SIGKILL');
    await ended;
  }

  #start(): Promise<ChildProcess> {
    this.#process ??= this.#after.then(() => new Promise((resolve, reject) => {
      const { folder, folders, name } = this.app;
      const allowed = [folder, this.#codeDir, ...Object.values(folders)].map((path) => `--allow-fs-read=${path}`);
      for (const path of Object.values(folders)) allowed.push(`--allow-fs-write=${path}`);
      const child = fork(this.#main, {
        cwd: folder,
        // The user's environment can have secrets. Windows adds a few values of its own, such as the name of the user.
        env: {},
        execArgv: ['--permission', ...allowed, '--disable-sigusr1', '--disable-warning=ExperimentalWarning'],
        serialization: 'advanced',
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      } as Parameters<typeof fork>[2]);
      this.#running = child;
      const shared = this.#shared = this.#share();
      this.#tell({ type: 'start', app: this.app });
      const late = setTimeout(() => child.kill('SIGKILL'), this.#startLimit);
      for (const stream of [child.stdout, child.stderr]) stream?.on('data', (text) => this.#log.write(text));
      child.on('error', (error) => this.#log.line(`${name}: ${error.message}`));
      child.on('message', (message) => {
        if (child.killed) return;
        if ((message as FromApp)?.type === 'ready') {
          clearTimeout(late);
          this.#started();
          resolve(child);
          return;
        }
        try {
          this.#receive(message as FromApp);
        } catch (error) {
          // The app is not trusted to send what it should.
          this.#log.line(`${name} sent something wrong: ${(error as Error).message}`);
          child.kill('SIGKILL');
        }
      });
      // After the last output and the last message.
      child.on('close', (code) => {
        clearTimeout(late);
        shared.stop();
        if (this.#running === child) this.#process = this.#running = undefined;
        this.#log.line(`${name} stopped (${code ?? 'by force'})`);
        reject(new Error(`${name} does not start`));
        for (const answer of this.#answers.values()) this.#break(answer);
      });
    }));
    return this.#process;
  }

  #receive(message: FromApp): void {
    if (message.type === 'produce') return this.#produce(message);
    if (message.type === 'files') return this.#useFiles(message);
    if (message.type === 'share') return this.#shareFile(message);
    if (message.type === 'stopped') return this.#stopped?.();
    const answer = 'id' in message ? this.#answers.get(message.id) : undefined;
    // The browser can have gone already.
    if (answer === undefined || message.type === 'ready') return;
    const { response, done } = answer;
    if (message.type === 'head') {
      // Node.js decides these for the connection to the browser.
      const own = /^(?:connection|content-length|keep-alive|transfer-encoding|upgrade)$/i;
      response.writeHead(message.status, message.headers.filter(([name]) => !own.test(name)).flat());
      response.flushHeaders();
    } else if (message.type === 'part') {
      const more = (): void => this.#tell({ type: 'more', id: message.id });
      if (response.write(message.data)) more();
      else response.once('drain', more);
    } else if (message.type === 'end') {
      response.end(done);
    } else {
      this.#break(answer);
    }
  }

  /** The app does not say which app it is, and can only send to the channels that its author declared. */
  #produce({ id, channel, state }: FromApp & { type: 'produce' }): void {
    if (!this.app.wiring.producers.some((producer) => producer.channel === channel)) throw new Error('a message for a channel that it did not declare');
    if (typeof state !== 'string' && !(state instanceof Uint8Array)) throw new Error('a message that is not text or bytes');
    // The launcher's own, for the files of the user. An app gets them through the contract.
    if (channel === this.#files.channel) return this.#tell({ type: 'produced', id, error: `only the launcher sends to the channel "${channel}"` });
    this.#relay.send(channel, this.app.package, state).then(
      (answer) => this.#tell({ type: 'produced', id, answer }),
      (error: Error) => this.#tell({ type: 'produced', id, error: error.message }),
    );
  }

  /** Only the interfaces that its author declared, and only what the contract allows, which the app's process checked already. */
  #useFiles({ id, files, use, name, text }: FromApp & { type: 'files' }): void {
    if (!this.app.wiring.userFiles.includes(files)) throw new Error('files of an interface that it did not declare');
    if (!['read', 'write', 'list', 'remove'].includes(use)) throw new Error('not a use of files');
    if (use !== 'list') this.#rules.name(name);
    if (use === 'write') this.#rules.text(text);
    void this.#files.use(this.app.package, files, use, name, text).then((outcome) => this.#tell({ type: 'filed', id, ...outcome }));
  }

  /** Only an interface that its author declared. What the app asks for is checked where it is done. */
  #shareFile({ type, id, share, ...use }: FromApp & { type: 'share' }): void {
    if (!this.app.wiring.fileShares.includes(share)) throw new Error('a file share that it did not declare');
    if (!['offer', 'withdraw', 'fetch'].includes(use.use)) throw new Error('not a use of a file share');
    void this.#shared!.use(use).then((outcome) => this.#tell({ type: 'shared', id, ...outcome }));
  }

  #break({ response, done }: AppAnswer): void {
    if (response.headersSent) response.destroy();
    else response.writeHead(502, { 'content-type': 'text/plain' }).end('The app stopped. Try again.');
    done();
  }

  #tell(message: ToApp): void {
    if (this.#running?.connected) this.#running.send(message, () => {});
  }
}
