import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { AppPacker } from '../../src/app-packer.ts';
import { ContractChecker } from '../../src/contract-checker.ts';
import { LauncherPacker } from '../../src/launcher-packer.ts';
import type { NodeRelease } from '../../src/launcher/node-release.ts';
import type { PackedApp } from '../../src/packed-app.ts';
import { SiteBuilder } from '../../src/site-builder.ts';
import { Fixtures } from '../fixtures.ts';
import { FakeBrowser } from './fake-browser.ts';
import { FakePage } from './fake-page.ts';

/** A user's computer with the packed launcher on it, and a page to get the apps from. */
export class Computer {
  readonly page: FakePage;
  readonly port: number;
  readonly home: string;
  readonly fixtures: Fixtures;
  readonly browser = new FakeBrowser();
  readonly launcher: string;
  /** For the apps that are packed here: the computer that runs the central one. */
  hostKey = '';
  readonly #versions = new Map<string, number>();

  constructor(home: string, fixtures: Fixtures, page: FakePage, port: number) {
    this.home = home;
    this.fixtures = fixtures;
    this.page = page;
    this.port = port;
    this.launcher = this.pack();
  }

  /** What the bootstrap script does: installs Node.js, here the one that runs this test, and the launcher. */
  install(): void {
    writeFileSync(join(this.home, 'launcher.mjs'), this.launcher);
    this.installNode();
  }

  installNode(): void {
    const { version, program } = this.node();
    mkdirSync(join(this.home, 'node', version), { recursive: true });
    writeFileSync(join(this.home, 'node/current'), version);
    try {
      linkSync(process.execPath, program);
    } catch {
      copyFileSync(process.execPath, program);
    }
  }

  /** With the `page` of another computer, both get the same apps. */
  static async start(t: TestContext, page?: FakePage): Promise<Computer> {
    const computer = await Computer.empty(t, page);
    computer.install();
    return computer;
  }

  /** A computer without Node.js and the launcher. */
  static async empty(t: TestContext, page?: FakePage): Promise<Computer> {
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

  node(): { version: string; program: string } {
    const { node: version } = process.versions;
    return { version, program: join(this.home, 'node', version, process.platform === 'win32' ? 'node.exe' : 'node') };
  }

  /** The launcher for this page and port. `extra` makes it a different version. */
  pack(extra = ''): string {
    return `${new LauncherPacker(join(import.meta.dirname, '../../src')).pack({ page: this.page.origin, port: this.port })}${extra}`;
  }

  /** Packs an app as the workflow does. Each call for the same name gives a newer version. */
  async app(source?: string, name = 'demo', files?: Record<string, string>): Promise<PackedApp> {
    const { root, packageDir } = await this.fixtures.installed(source, `@gunesis-game/${name}`, files);
    const { compliant, problems } = await new ContractChecker(check, wiring).check(packageDir);
    if (compliant === undefined) throw new Error(problems.join('\n'));
    const patch = (this.#versions.get(name) ?? 0) + 1;
    this.#versions.set(name, patch);
    return new AppPacker(this.port, this.hostKey).pack(root, { name: `@gunesis-game/${name}`, version: `1.0.${patch}`, integrity: '' }, compliant);
  }

  publish(apps: PackedApp[], launcher = this.launcher, node: NodeRelease = { version: this.node().version, sha256: {} }): void {
    this.page.files = new SiteBuilder(launcher, node, {}).build(apps);
  }

  /** Runs the launcher as the bootstrap script does. Returns what it prints. */
  async run(...options: string[]): Promise<{ text: string; failed: boolean }> {
    return new Promise((resolve) => {
      const env = { ...process.env, CF_INFRA_NO_BROWSER: '1', SECRET: 'of the user' };
      execFile(process.execPath, [join(this.home, 'launcher.mjs'), ...options], { env }, (error, stdout, stderr) => resolve({ text: stdout + stderr, failed: error !== null }));
    });
  }

  async stop(): Promise<void> {
    if (existsSync(join(this.home, 'launcher.mjs'))) await this.run('--stop');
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
