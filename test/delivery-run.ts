import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import type { AppInstaller } from '../src/app-installer.ts';
import { AppLister } from '../src/app-lister.ts';
import { ContractChecker } from '../src/contract-checker.ts';
import { Delivery } from '../src/delivery.ts';
import type { ListedApp } from '../src/launcher/listed-app.ts';
import type { Outcome } from '../src/outcome.ts';
import { PagePlatform } from '../src/page-platform.ts';
import { PageSources } from '../src/page-sources.ts';
import { Registry } from '../src/registry.ts';
import { RelayPlatform } from '../src/relay-platform.ts';
import { SiteBuilder } from '../src/site-builder.ts';
import { WorkerPacker } from '../src/worker-packer.ts';
import { FakeCloudflare } from './fake-cloudflare.ts';
import { Fixtures } from './fixtures.ts';

/** Runs delivery against an in-memory account and registry. The names and versions of packages decide what is in them. */
export class DeliveryRun {
  readonly cloudflare = new FakeCloudflare();
  /** The versions that were installed, as `name@version`. */
  readonly installs: string[] = [];
  /** Versions that cannot be installed. */
  readonly broken = new Set<string>();
  /** What the relay gets for Google Drive. */
  driveSecrets: Record<string, string> = { GOOGLE_DRIVE_CLIENT_ID: 'id', GOOGLE_DRIVE_CLIENT_SECRET: 'secret', DRIVE_SEAL_KEY: 'key' };
  readonly #fixtures: Fixtures;
  readonly #dryRun: boolean;
  readonly #sources = join(import.meta.dirname, '../src');

  constructor(test: TestContext, packages: Record<string, string> = { demo: '1.0.0' }, dryRun = false) {
    this.#fixtures = new Fixtures(test);
    this.#dryRun = dryRun;
    this.cloudflare.packages = packages;
  }

  async run(buildId = 'b1'): Promise<Outcome[]> {
    const launcher = { name: 'launcher', version: '1.0.0', content: Buffer.from('the launcher') };
    const archives = (apps: ListedApp[]): [string, Buffer][] => apps.map((app) => [`/npm/${app.package}.tgz`, Buffer.from(app.package)]);
    const projects = { first: () => 'the first project', build: async (apps: ListedApp[]) => ({ project: { 'pnpm-lock.yaml': '' }, files: new Map(archives(apps)) }) };
    const packer = new WorkerPacker(this.#sources);
    const relay = new RelayPlatform(this.cloudflare, packer.pack('relay'), { DRIVE_RETURN: 'http://127.0.0.1:4100/drive-connected' }, this.driveSecrets);
    return new Delivery(
      new Registry('Gunesis-Game', 'token', this.cloudflare.fetch),
      { use: this.#install.bind(this) } as Pick<AppInstaller, 'use'> as AppInstaller,
      new ContractChecker(check, wiring),
      new AppLister(4100),
      new SiteBuilder(projects, launcher, new PageSources(this.#sources).read()),
      this.#dryRun ? undefined : new PagePlatform(this.cloudflare, packer.pack(), relay),
      buildId,
    ).run();
  }

  /** Runs, and returns only what happened to what. */
  async statuses(buildId?: string): Promise<string[]> {
    return this.brief(await this.run(buildId));
  }

  brief(outcomes: Outcome[]): string[] {
    return outcomes.map(({ subject, status }) => `${subject.replace('@gunesis-game/', '').replace('https://apps.gunesis.net', 'page')}: ${status}`);
  }

  /** The apps in the list that users get. */
  apps(): string[] {
    return JSON.parse(this.cloudflare.latest.files.get('/apps.json')!.content).apps.map(({ name, version }) => `${name}@${version}`);
  }

  async #install({ name, version }: { name: string; version: string }, callback: (root: string) => Promise<unknown>): Promise<unknown> {
    const install = `${name}@${version}`.replace('@gunesis-game/', '');
    this.installs.push(install);
    if (this.broken.has(install)) throw new Error('pnpm install failed');
    const { sender, subscriber } = this.#fixtures;
    const files = name.includes('sender') ? sender : name.includes('subscriber') ? subscriber : undefined;
    const { root, packageDir } = await this.#fixtures.installed(undefined, name, files);
    if (name.endsWith('lib-x')) this.#fixtures.manifest(packageDir, (manifest) => { delete manifest.cfInfra; });
    if (version.endsWith('-bad')) this.#fixtures.manifest(packageDir, (manifest) => { manifest.bin = 'x'; });
    if (name.endsWith('slashes')) this.#fixtures.manifest(packageDir, (manifest) => { manifest.cfInfra.pathUrl = 'https://app.invalid//other.example/'; });
    return callback(root);
  }
}
