import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { AppList } from './app-list.ts';
import type { HomeFolder } from './home-folder.ts';
import type { SignIn } from './sign-in.ts';

/**
 * Lets pnpm install the project of the page: the launcher, Node.js and the apps. Every other project gets a folder of
 * its own, so that what runs is never changed. The bootstrap script installs pnpm and the first project.
 */
export class Installer {
  readonly #home: HomeFolder;
  readonly #signIn: SignIn;
  readonly #page: string;
  readonly #folder = 'projects';

  constructor(home: HomeFolder, signIn: SignIn, page: string) {
    this.#home = home;
    this.#signIn = signIn;
    this.#page = page;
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

  /** Removes the projects with other names. Only call this while no app runs. */
  async clean(names: string[]): Promise<void> {
    this.#home.keepOnly(this.#folder, names);
    await this.#pnpm(this.#home.path, {}, 'store', 'prune');
  }

  async #pnpm(folder: string, env: Record<string, string>, ...options: string[]): Promise<void> {
    const program = this.#home.in('pnpm', process.platform === 'win32' ? 'pnpm.exe' : 'pnpm');
    try {
      await promisify(execFile)(program, options, { cwd: folder, env: { ...process.env, ...env }, windowsHide: true });
    } catch (error) {
      const { stdout, stderr } = error as { stdout?: string; stderr?: string };
      throw new Error(`pnpm ${options[0]} failed: ${(stderr || stdout || String(error)).trim().slice(-1000)}`);
    }
  }
}
