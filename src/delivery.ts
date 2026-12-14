import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppInstaller } from './app-installer.ts';
import type { AppLister } from './app-lister.ts';
import type { ContractChecker } from './contract-checker.ts';
import type { ListedApp } from './launcher/listed-app.ts';
import type { Outcome } from './outcome.ts';
import type { PagePlatform } from './page-platform.ts';
import type { PublishedPage } from './published-page.ts';
import type { Registry } from './registry.ts';
import type { Release } from './release.ts';
import type { SiteBuilder } from './site-builder.ts';

/** Scans the registry, checks every package against the contract, and publishes the page with the apps that comply. */
export class Delivery {
  readonly #registry: Registry;
  readonly #installer: AppInstaller;
  readonly #checker: ContractChecker;
  readonly #lister: AppLister;
  readonly #site: SiteBuilder;
  /** Absent in a dry run. */
  readonly #platform: PagePlatform | undefined;
  /** Identifies this repository's sources and contract version, and its settings. */
  readonly #buildId: string;

  constructor(
    registry: Registry,
    installer: AppInstaller,
    checker: ContractChecker,
    lister: AppLister,
    site: SiteBuilder,
    platform: PagePlatform | undefined,
    buildId: string,
  ) {
    this.#registry = registry;
    this.#installer = installer;
    this.#checker = checker;
    this.#lister = lister;
    this.#site = site;
    this.#platform = platform;
    this.#buildId = buildId;
  }

  async run(): Promise<Outcome[]> {
    const names = await this.#registry.packages();
    const published = await this.#platform?.published();
    // The registry leaves out what the token may not read, so an empty list is more likely a wrong token.
    if (names.length === 0 && Object.keys(published?.apps ?? {}).length > 0) throw new Error('the registry lists no packages, but the page has apps');

    const releases: Release[] = [];
    const outcomes: Outcome[] = [];
    const unread: string[] = [];
    for (const name of names) {
      try {
        releases.push(await this.#registry.release(name));
      } catch (error) {
        unread.push(name);
        outcomes.push({ subject: name, status: 'failed', details: [(error as Error).message] });
      }
    }
    const input = this.#hash(JSON.stringify([this.#buildId, releases]));
    if (this.#platform && unread.length === 0 && published?.input === input) return [await this.#unchanged(this.#platform, published)];

    const apps: ListedApp[] = [];
    const failed = [...unread];
    for (const release of releases) {
      const outcome = await this.#take(release, apps);
      outcomes.push(outcome);
      if (outcome.status === 'failed' || outcome.status === 'not compliant') failed.push(release.name);
    }
    // An update that does not work must not take the app away from its users.
    const lost: string[] = [];
    const keepPublished = async (name: string): Promise<void> => {
      const version = published?.apps[this.#short(name)];
      if (version === undefined) return;
      // The same version would only fail again.
      const same = releases.some((release) => release.name === name && release.version === version);
      if (same || !await this.#keep(name, version, apps, outcomes)) lost.push(`${name}@${version}`);
    };
    for (const name of failed) await keepPublished(name);
    return [...outcomes, ...await this.#publish(apps, failed.length === 0 ? input : '', published, lost)];
  }

  async #unchanged(platform: PagePlatform, { apps }: PublishedPage): Promise<Outcome> {
    const details = Object.entries(apps).map(([name, version]) => `${name}@${version}`);
    try {
      const changed = await platform.verify();
      return { subject: platform.address, status: changed ? 'published' : 'up to date', details: changed ? [...details, 'only the relay changed'] : details };
    } catch (error) {
      return { subject: platform.address, status: 'failed', details: [(error as Error).message] };
    }
  }

  /** Adds the release to `apps` if it complies. */
  async #take(release: Release, apps: ListedApp[]): Promise<Outcome> {
    const subject = `${release.name}@${release.version}`;
    try {
      return await this.#installer.use(release, async (root) => {
        const packageDir = await realpath(join(root, 'node_modules', release.name));
        const { app, problems, compliant } = await this.#checker.check(packageDir);
        if (!app) return { subject, status: 'not an app', details: [] };
        if (compliant === undefined) return { subject, status: 'not compliant', details: problems };
        const listed = this.#lister.list(packageDir, release, compliant);
        apps.push(listed);
        return { subject, status: 'compliant', details: [listed.pathUrl] };
      });
    } catch (error) {
      return { subject, status: 'failed', details: [(error as Error).message] };
    }
  }

  /** Takes the version that users have now instead of the latest one. Returns whether that worked. */
  async #keep(name: string, version: string, apps: ListedApp[], outcomes: Outcome[]): Promise<boolean> {
    let outcome: Outcome;
    try {
      outcome = await this.#take(await this.#registry.release(name, version), apps);
    } catch (error) {
      outcome = { subject: `${name}@${version}`, status: 'failed', details: [(error as Error).message] };
    }
    const kept = outcome.status === 'compliant';
    outcomes.push(kept ? { ...outcome, details: ['users keep this version'] } : outcome);
    return kept;
  }

  async #publish(apps: ListedApp[], input: string, published: PublishedPage | undefined, lost: string[]): Promise<Outcome[]> {
    // A fixed order, so that the same apps always give the same page.
    const sorted = apps.toSorted((a, b) => a.name < b.name ? -1 : 1);
    const versions = Object.fromEntries(sorted.map(({ name, version }) => [name, version]));
    const files = await this.#site.build(sorted);
    const details = [`${apps.length} apps, ${files.size} files`];
    if (!this.#platform) return [{ subject: 'the page', status: 'built', details: [...details, 'nothing was uploaded'] }];
    const subject = this.#platform.address;
    if (lost.length > 0) return [{ subject, status: 'failed', details: ['nothing was published, because these apps would disappear:', ...lost] }];
    try {
      const changed = await this.#platform.publish(files, { input, apps: versions });
      const removed = Object.keys(published?.apps ?? {}).filter((name) => versions[name] === undefined);
      return [
        ...removed.map((name): Outcome => ({ subject: name, status: 'removed', details: ['there is no such app in the registry any more'] })),
        { subject, status: changed ? 'published' : 'up to date', details },
      ];
    } catch (error) {
      return [{ subject, status: 'failed', details: [(error as Error).message] }];
    }
  }

  #short(packageName: string): string {
    return packageName.slice(packageName.indexOf('/') + 1);
  }

  #hash(text: string): string {
    return createHash('sha256').update(text).digest('hex');
  }
}
