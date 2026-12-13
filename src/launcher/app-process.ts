import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import type { StateFolders } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-folders.ts';
import type { AnswerTarget } from './answer-target.ts';
import type { AppAnswer } from './app-answer.ts';
import type { FromApp } from './app/from-app.ts';
import type { ToApp } from './app/to-app.ts';
import type { InstalledApp } from './installed-app.ts';
import type { LogFile } from './log-file.ts';
import type { StateClient } from './state-client.ts';

/**
 * Runs one app in a process of its own, which can read the files of the app and nothing else.
 * Also runs the store in this way, which can use its two folders as well.
 * The process starts with the first request, and starts again after it stopped.
 */
export class AppProcess {
  readonly app: InstalledApp;
  readonly #codeDir: string;
  readonly #main: string;
  readonly #log: LogFile;
  readonly #data: StateClient | StateFolders;
  readonly #answers = new Map<number, AppAnswer>();
  readonly #startLimit = 30_000;
  #process: Promise<ChildProcess> | undefined;
  #running: ChildProcess | undefined;
  #retired = false;
  #count = 0;

  /**
   * Takes the folder with the launcher's own modules, and the one in it that starts an app.
   * With a `StateClient`, this runs the Bootstrap class of the package, and with `StateFolders` its StateStore class.
   */
  constructor(app: InstalledApp, codeDir: string, main: string, log: LogFile, data: StateClient | StateFolders) {
    this.app = app;
    this.#codeDir = codeDir;
    this.#main = main;
    this.#log = log;
    this.#data = data;
  }

  /** Resolves when the browser has the whole answer. */
  async handle(request: Omit<ToApp & { type: 'request' }, 'id' | 'type'>, response: AnswerTarget): Promise<void> {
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
      if (this.#retired && this.#answers.size === 0) this.stop();
    }
  }

  /** Stops the process after the requests that it is working on. Resolves when it has ended. */
  retire(): Promise<void> {
    this.#retired = true;
    const ended = new Promise<void>((resolve) => this.#running ? this.#running.once('close', () => resolve()) : resolve());
    if (this.#answers.size === 0) this.stop();
    else setTimeout(() => this.stop(), 60_000).unref();
    return ended;
  }

  stop(): void {
    this.#running?.kill('SIGKILL');
  }

  #start(): Promise<ChildProcess> {
    this.#process ??= new Promise((resolve, reject) => {
      const { folder, pathUrl, name } = this.app;
      const folders = 'ask' in this.#data ? undefined : this.#data;
      const [entry, takes] = folders === undefined ? [this.app.entry, this.app.takes] : [this.app.storeEntry!, this.app.storeTakes!];
      const allowed = [folder, this.#codeDir, ...Object.values(folders ?? {})].map((path) => `--allow-fs-read=${path}`);
      for (const path of Object.values(folders ?? {})) allowed.push(`--allow-fs-write=${path}`);
      const child = fork(this.#main, [pathToFileURL(entry).href, pathUrl, takes.join(), JSON.stringify(folders ?? null)], {
        cwd: folder,
        // The user's environment can have secrets. Windows adds a few values of its own, such as the name of the user.
        env: {},
        execArgv: ['--permission', ...allowed, '--disable-sigusr1'],
        serialization: 'advanced',
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      } as Parameters<typeof fork>[2]);
      this.#running = child;
      const late = setTimeout(() => child.kill('SIGKILL'), this.#startLimit);
      for (const stream of [child.stdout, child.stderr]) stream?.on('data', (text) => this.#log.write(text));
      child.on('error', (error) => this.#log.line(`${name}: ${error.message}`));
      child.on('message', (message) => {
        if (child.killed) return;
        if ((message as FromApp)?.type === 'ready') {
          clearTimeout(late);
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
        if (this.#running === child) this.#process = this.#running = undefined;
        this.#log.line(`${name} stopped (${code ?? 'by force'})`);
        reject(new Error(`${name} does not start`));
        for (const answer of this.#answers.values()) this.#break(answer);
      });
    });
    return this.#process;
  }

  #receive(message: FromApp): void {
    if (message.type === 'ask') return this.#ask(message);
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

  /** The name of the app is not from the message, so an app only gets its own data. */
  #ask({ id, name, method, url, headers, body }: FromApp & { type: 'ask' }): void {
    if (!('ask' in this.#data) || !this.app.data.some((data) => data.name === name) || !(body instanceof Uint8Array)) throw new Error('a request for data that is not its own');
    const { package: app, version } = this.app;
    void this.#data.ask({ app, version, name, method, url, headers }, body).then((answer) => this.#tell({ type: 'told', id, ...answer }));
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
