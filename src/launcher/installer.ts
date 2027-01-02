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
 * Lets pnpm install the project of the page: the launcher, Node.js and the apps. There is one project, and pnpm updates
 * it while they run: what runs stays in the folder of its own version until `clean`. The bootstrap script installs pnpm
 * and the first project.
 */
export class Installer {
  readonly #home: HomeFolder;
  readonly #signIn: SignIn;
  readonly #page: string;
  readonly #log: LogFile;
  readonly #folder = 'project';

  constructor(home: HomeFolder, signIn: SignIn, page: string, log: LogFile) {
    this.#home = home;
    this.#signIn = signIn;
    this.#page = page;
    this.#log = log;
  }

  /** Returns a name that is different for every project. */
  async install(project: AppList['project']): Promise<string> {
    for (const [file, content] of Object.entries(project)) this.#home.write(join(this.#folder, file), content);
    // Otherwise pnpm removes earlier versions by itself after a week, also when they run. In minutes, so 100 years.
    await this.#pnpm({ ...await this.#access(), PNPM_CONFIG_MODULES_CACHE_MAX_AGE: '52560000' }, 'install', '--prod', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile');
    return createHash('sha256').update(JSON.stringify(project)).digest('hex').slice(0, 16);
  }

  get folder(): string {
    return this.#home.in(this.#folder);
  }

  /** Removes every version that the project does not have any more. Only call this while none of them runs. */
  async clean(): Promise<void> {
    // It looks at our registry too, to check the lockfile.
    await this.#pnpm(await this.#access(), 'prune', '--prod', '--ignore-scripts', '--ignore-pnpmfile');
    await this.#pnpm({}, 'store', 'prune');
  }

  /** Lets pnpm use our registry as the user. */
  async #access(): Promise<Record<string, string>> {
    this.#home.write('npmrc', `${this.#page.replace(/^https?:/, '')}/npm/:_authToken=\${PAGE_TOKEN}\n`);
    return { PNPM_CONFIG_NPMRC_AUTH_FILE: this.#home.in('npmrc'), PAGE_TOKEN: await this.#signIn.token() };
  }

  async #pnpm(env: Record<string, string>, ...options: string[]): Promise<void> {
    const program = this.#home.in('pnpm', process.platform === 'win32' ? 'pnpm.exe' : 'pnpm');
    const child = spawn(program, [...options, '--reporter=ndjson'], { cwd: this.folder, env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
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
