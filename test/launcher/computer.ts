import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { AppCatalogue } from '../../src/app-catalogue.ts';
import { ContractChecker } from '../../src/contract-checker.ts';
import type { ApprovedApp } from '../../src/approved-app.ts';
import { Fixtures } from '../fixtures.ts';
import { FakeBrowser } from './fake-browser.ts';
import { FakePage } from './fake-page.ts';

/** A user's computer with the native launcher on it, and a page to get the apps from. */
export class Computer {
  readonly page: FakePage;
  readonly port: number;
  readonly home: string;
  readonly fixtures: Fixtures;
  readonly browser = new FakeBrowser();
  /** The computer that runs the central app. */
  hostKey = '';
  readonly registry: string;
  readonly #roots = new Map<string, string>();
  readonly #versions = new Map<string, number>();

  constructor(home: string, fixtures: Fixtures, page: FakePage, port: number) {
    this.home = home;
    this.fixtures = fixtures;
    this.page = page;
    this.port = port;
    this.registry = page.registry ??= join(home, 'fixture-registry.json');
  }

  static async start(t: TestContext, page?: FakePage): Promise<Computer> {
    let computer: Computer | undefined;
    // Before the folder is removed, because Windows does not remove a program that is running.
    t.after(async () => {
      if (!t.passed) computer?.#showLogs(t);
      await computer?.stop();
    });
    const fixtures = new Fixtures(t);
    computer = new Computer(join(fixtures.dir({ 'cf-infra/.keep': '' }), 'cf-infra'), fixtures, page ?? await FakePage.start(t), await Computer.freePort());
    return computer;
  }

  static async freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }

  /** Checks an app as delivery does. Each call for the same name gives a newer version. */
  async app(source?: string, name = 'demo', files?: Record<string, string>): Promise<ApprovedApp> {
    const { root, packageDir } = await this.fixtures.installed(source, `@gunesis-game/${name}`, files);
    const { compliant, problems } = await new ContractChecker(check, wiring).check(packageDir);
    if (compliant === undefined) throw new Error(problems.join('\n'));
    const patch = (this.#versions.get(name) ?? 0) + 1;
    this.#versions.set(name, patch);
    const integrity = 'sha512-' + createHash('sha512').update(root).digest('base64');
    this.#roots.set(integrity, root);
    return new AppCatalogue(this.port, this.hostKey).describe(root, { name: `@gunesis-game/${name}`, version: `1.0.${patch}`, integrity }, compliant);
  }

  publish(apps: ApprovedApp[]): void {
    const locks: Record<string, string> = {};
    const catalogue = apps.map(({ release }) => {
      const lock = JSON.stringify({ root: this.#roots.get(release.integrity), name: release.name, version: release.version });
      const lockSha256 = createHash('sha256').update(lock).digest('hex');
      const lockPath = '/locks/' + lockSha256 + '.yaml';
      locks[lockPath] = lock;
      return { ...release, lockSha256, lockPath };
    });
    writeFileSync(this.registry, JSON.stringify({ catalogue, locks }));
    this.page.files.set('/apps.json', JSON.stringify({ apps: apps.map(app => app.listed) }));
  }

  damage(app: ApprovedApp): void {
    const data = JSON.parse(readFileSync(this.registry, 'utf8'));
    const item = data.catalogue.find((r: ApprovedApp['release']) => r.name === app.release.name);
    data.locks[item.lockPath] += ' ';
    writeFileSync(this.registry, JSON.stringify(data));
  }

  /** Runs the launcher as the bootstrap script does. Returns what it prints. */
  async run(...options: string[]): Promise<{ text: string; failed: boolean }> {
    return new Promise((resolve) => {
      const settings = { directory: this.home, page: this.page.origin, port: this.port, registry: this.registry };
      const env = { ...process.env, TEST_COMPUTER: JSON.stringify(settings), CF_INFRA_NO_BROWSER: '1', SECRET: 'of the user' };
      execFile(process.execPath, [join(import.meta.dirname, 'fixture-runtime.ts'), ...options], { env }, (error, stdout, stderr) => resolve({ text: stdout + stderr, failed: error !== null }));
    });
  }

  async stop(): Promise<void> {
    await this.run('--stop');
    await wait(500);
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
    for (const name of ['launcher', 'demo', 'other', 'central']) {
      const log = join(this.home, 'logs', `${name}.log`);
      if (existsSync(log)) t.diagnostic(`${name}:\n${readFileSync(log, 'utf8')}`);
    }
  }
}
