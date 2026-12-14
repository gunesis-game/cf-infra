import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { AppList } from './app-list.ts';
import type { HomeFolder } from './home-folder.ts';
import type { LogFile } from './log-file.ts';
import type { SignIn } from './sign-in.ts';

/**
 * Lets pnpm install the project of the page: the launcher, Node.js and the apps. Every other project gets a folder of
 * its own, so that what runs is never changed. The bootstrap script installs pnpm and the first project.
 */
export class Installer {
  readonly #home: HomeFolder;
  readonly #signIn: SignIn;
  readonly #page: string;
  readonly #log: LogFile;
  readonly #folder = 'projects';

  constructor(home: HomeFolder, signIn: SignIn, page: string, log: LogFile) {
    this.#home = home;
    this.#signIn = signIn;
    this.#page = page;
    this.#log = log;
  }

  /** Returns the name of the project. The next start uses it. */
  async install(project: AppList['project']): Promise<string> {
    const name = createHash('sha256').update(JSON.stringify(project)).digest('hex').slice(0, 16);
    for (const [file, content] of Object.entries(project)) this.#home.write(join(this.#folder, name, file), content);
    this.#home.write('npmrc', `${this.#page.replace(/^https?:/, '')}/npm/:_authToken=\${PAGE_TOKEN}\n`);
    const token = { PNPM_CONFIG_NPMRC_AUTH_FILE: this.#home.in('npmrc'), PAGE_TOKEN: await this.#signIn.token() };
    await this.#pnpm(this.folder(name), token, 'install', '--prod', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile');
    this.#home.write('current', name);
    return name;
  }

  folder(name: string): string {
    return this.#home.in(this.#folder, name);
  }

  /** Removes the projects with other names, and what only they needed. Only call this while no app runs. */
  async clean(names: string[]): Promise<void> {
    if (this.#home.keepOnly(this.#folder, names)) await this.#pnpm(this.#home.path, {}, 'store', 'prune');
  }

  async #pnpm(folder: string, env: Record<string, string>, ...options: string[]): Promise<void> {
    const program = this.#home.in('pnpm', process.platform === 'win32' ? 'pnpm.exe' : 'pnpm');
    const child = spawn(program, [...options, '--reporter=ndjson'], { cwd: folder, env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    const ended = once(child, 'close');
    const errors: string[] = [];
    for await (const line of createInterface({ input: child.stderr })) {
      const event = this.#event(line);
      if (event.name === 'pnpm:request-retry') this.#log.line(`pnpm tries ${event.url} again in ${event.timeout / 1000} seconds: ${event.error.code ?? ''} ${event.error.message}`);
      if (event.level === 'error') errors.push(event.message);
    }
    const [code] = await ended;
    if (code !== 0) throw new Error(`pnpm ${options[0]} failed: ${errors.join('\n') || `it stopped with ${code}`}`);
  }

  /** pnpm writes one event per line. Anything else that it writes is a problem. */
  #event(line: string): any {
    try {
      return JSON.parse(line);
    } catch {
      return { level: 'error', message: line };
    }
  }
}
