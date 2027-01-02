import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { AppLister } from '../../src/app-lister.ts';
import { ContractChecker } from '../../src/contract-checker.ts';
import { LauncherPacker } from '../../src/launcher-packer.ts';
import type { ListedApp } from '../../src/launcher/listed-app.ts';
import { PackageRegistry } from '../../src/package-registry.ts';
import type { PackedLauncher } from '../../src/packed-launcher.ts';
import { Pnpm } from '../../src/pnpm.ts';
import { ProjectBuilder } from '../../src/project-builder.ts';
import type { Registry } from '../../src/registry.ts';
import { SiteBuilder } from '../../src/site-builder.ts';
import { Fixtures } from '../fixtures.ts';
import { FakeBrowser } from './fake-browser.ts';
import { FakePage } from './fake-page.ts';

/** A user's computer with the launcher on it, and a page to get the apps from. */
export class Computer {
  readonly page: FakePage;
  readonly port: number;
  readonly home: string;
  readonly fixtures: Fixtures;
  readonly browser: FakeBrowser;
  readonly launcher: PackedLauncher;
  /** What the launcher uses of others, for the tests that need it, because pnpm downloads it from npmjs. */
  libraries: Readonly<Record<string, string>> = {};
  readonly #versions = new Map<string, number>();

  constructor(home: string, fixtures: Fixtures, page: FakePage, port: number, launcher: PackedLauncher) {
    this.home = home;
    this.fixtures = fixtures;
    this.page = page;
    this.port = port;
    this.launcher = launcher;
    page.relay.google.secrets.DRIVE_RETURN = `http://127.0.0.1:${port}/drive-connected`;
    this.browser = new FakeBrowser(page.relay.google);
  }

  /** What the bootstrap script does, with the pnpm and the Node.js that run this test. */
  async install(): Promise<void> {
    this.installPnpm();
    mkdirSync(this.project, { recursive: true });
    writeFileSync(join(this.project, 'package.json'), this.projects().first());
    writeFileSync(join(this.project, 'launcher.tgz'), this.launcher.content);
    // With the same settings as later, because pnpm makes everything again for another store.
    await promisify(execFile)(process.env.npm_execpath!, ['install', '--prod', '--ignore-scripts'], { cwd: this.project, env: this.environment() });
  }

  get project(): string {
    return join(this.home, 'project');
  }

  /** Every version of our own packages that is installed, also the ones that are only there because they ran. */
  installed(): string[] {
    return readdirSync(join(this.project, 'node_modules/.pnpm')).filter((name) => name.startsWith('@gunesis-game+')).map((name) => name.slice('@gunesis-game+'.length)).sort();
  }

  /** Waits until these are the only ones, because the launcher removes the others in the background. */
  async cleaned(...names: string[]): Promise<void> {
    const wanted = JSON.stringify(names.sort());
    for (let count = 0; JSON.stringify(this.installed()) !== wanted; count++) {
      if (count > 150) throw new Error(`installed: ${this.installed().join(', ')}, and not ${wanted}`);
      await wait(100);
    }
  }

  installPnpm(): void {
    const from = process.env.npm_execpath!;
    const to = join(this.home, 'pnpm', process.platform === 'win32' ? 'pnpm.exe' : 'pnpm');
    mkdirSync(dirname(to), { recursive: true });
    try {
      linkSync(from, to);
    } catch {
      copyFileSync(from, to);
    }
  }

  /** With the `page` of another computer, both get the same apps. */
  static async start(t: TestContext, page?: FakePage): Promise<Computer> {
    const computer = await Computer.empty(t, page);
    await computer.install();
    return computer;
  }

  /** A computer without pnpm and the launcher. */
  static async empty(t: TestContext, page?: FakePage): Promise<Computer> {
    let computer: Computer | undefined;
    // Before the folder is removed, because Windows does not remove a program that is running.
    t.after(async () => {
      if (!t.passed) computer?.#showLogs(t);
      await computer?.stop();
    });
    const fixtures = new Fixtures(t);
    const [shared, port] = [page ?? await FakePage.start(t), await Computer.freePort()];
    computer = new Computer(join(fixtures.dir({ 'cf-infra/.keep': '' }), 'cf-infra'), fixtures, shared, port, await Computer.pack(shared, port));
    return computer;
  }

  static async freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }

  /** The launcher for this page and port. `extra` makes it a different version. */
  static async pack(page: FakePage, port: number, extra = {}): Promise<PackedLauncher> {
    return new LauncherPacker(join(import.meta.dirname, '../../src'), new Pnpm()).pack({ page: page.origin, port, gracePeriod: 3000, stun: '', ...extra });
  }

  /** Publishes an app to the registry, and checks it as the workflow does. Each call for the same name gives a newer version. */
  async app(source?: string, name = 'demo', files?: Record<string, string | Buffer>): Promise<ListedApp> {
    const { root, packageDir } = await this.fixtures.installed(source, `@gunesis-game/${name}`, files);
    const { compliant, problems } = await new ContractChecker(check, wiring).check(packageDir);
    if (compliant === undefined) throw new Error(problems.join('\n'));
    const patch = (this.#versions.get(name) ?? 0) + 1;
    this.#versions.set(name, patch);
    const version = `1.0.${patch}`;
    this.fixtures.manifest(packageDir, (manifest) => Object.assign(manifest, { version, dependencies: { '@gunesis-game/lib': '^1.0.0' } }));
    await this.page.registry.publish(join(root, 'node_modules/@gunesis-game/lib'));
    await this.page.registry.publish(packageDir);
    return new AppLister(this.port).list(packageDir, { name: `@gunesis-game/${name}`, version, integrity: '' }, compliant);
  }

  projects(launcher = this.launcher, node?: string): ProjectBuilder {
    const settings = readFileSync(join(dirname(fileURLToPath(import.meta.resolve('@gunesis-game/pnpm-plugin-cf-infra/package.json'))), 'pnpm-workspace.yaml'), 'utf8');
    return new ProjectBuilder(new PackageRegistry(this.page.registry as unknown as Registry, launcher), launcher, node, this.libraries, this.page.origin, settings, new Pnpm());
  }

  async publish(apps: ListedApp[], launcher = this.launcher, node?: string): Promise<void> {
    this.page.files = await new SiteBuilder(this.projects(launcher, node), launcher, {}).build(apps);
  }

  /** What the bootstrap script sets. */
  environment(): NodeJS.ProcessEnv {
    const pnpm = { PNPM_CONFIG_STORE_DIR: join(this.home, 'store'), PNPM_CONFIG_CACHE_DIR: join(this.home, 'cache'), PNPM_CONFIG_STATE_DIR: join(this.home, 'state') };
    return { ...process.env, ...pnpm, CF_INFRA_HOME: this.home, CF_INFRA_NO_BROWSER: '1', SECRET: 'of the user' };
  }

  /** Runs the launcher as the bootstrap script does. Returns what it prints. */
  async run(...options: string[]): Promise<{ text: string; failed: boolean }> {
    return this.answer('', ...options);
  }

  /** The same, with what the user types. Without anything, nobody can be asked. */
  async answer(typed: string, ...options: string[]): Promise<{ text: string; failed: boolean }> {
    return new Promise((resolve) => {
      const start = join(this.project, 'node_modules', this.launcher.name, 'launcher/start.mjs');
      const child = execFile(process.execPath, ['--disable-warning=ExperimentalWarning', start, ...options], { env: this.environment() }, (error, stdout, stderr) => resolve({ text: stdout + stderr, failed: error !== null }));
      child.stdin!.on('error', () => {});
      child.stdin!.end(typed);
    });
  }

  /** Resolves once the launcher has ended, which first stops its apps as planned. */
  async stop(): Promise<void> {
    if (existsSync(join(this.project, 'node_modules', this.launcher.name))) await this.run('--stop');
    // The launcher has the port until it ends.
    for (let count = 0; count < 100 && await this.#listening(); count++) await wait(100);
    await wait(500);
  }

  #listening(): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = connect(this.port, '127.0.0.1', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
  }

  /** Runs the launcher and opens the address that it prints. Returns the page that lists the apps. */
  async open(): Promise<string> {
    const { text } = await this.run();
    return this.settled((await this.browser.open(this.address(text))).text);
  }

  /** The address in what the launcher prints. */
  address(text: string): string {
    const [address] = /http:\S+/.exec(text) ?? [];
    if (address === undefined) throw new Error(`no address in: ${text}`);
    return address;
  }

  /** Waits until the launcher has the apps. */
  async settled(first?: string): Promise<string> {
    let text = first ?? (await this.browser.open(this.local('/'))).text;
    for (let count = 0; text.includes('Getting the apps'); count++) {
      if (count > 100) throw new Error('the launcher does not finish');
      await wait(100);
      text = (await this.browser.open(this.local('/'))).text;
    }
    return text;
  }

  /** Presses the button that looks for updates. */
  async update(): Promise<string> {
    await this.browser.send(this.local('/update'), { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } });
    return this.settled();
  }

  /** Opens an app from the list. Returns the cookie that the browser then has for it. */
  async enter(name = 'demo'): Promise<string> {
    const { headers } = await this.browser.send(this.local(`/open?app=${name}`), { headers: { 'sec-fetch-site': 'same-origin' } });
    const entered = await this.browser.send(headers.location!);
    return /^[^;]+/.exec(entered.headers['set-cookie']![0])![0];
  }

  /** An address of the launcher itself. */
  local(path: string): string {
    return `http://127.0.0.1:${this.port}${path}`;
  }

  url(path: string, name = 'demo'): string {
    return `http://${name}.localhost:${this.port}${path}`;
  }

  #showLogs(t: TestContext): void {
    for (const name of ['launcher', 'demo', 'other', 'notebook']) {
      const log = join(this.home, 'logs', `${name}.log`);
      if (existsSync(log)) t.diagnostic(`${name}:\n${readFileSync(log, 'utf8')}`);
    }
  }
}
