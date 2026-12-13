import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppInstaller } from './app-installer.ts';
import type { AppPacker } from './app-packer.ts';
import type { ContractChecker } from './contract-checker.ts';
import type { Outcome } from './outcome.ts';
import type { PackedApp } from './packed-app.ts';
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
  readonly #packer: AppPacker;
  readonly #site: SiteBuilder;
  /** Absent in a dry run. */
  readonly #platform: PagePlatform | undefined;
  /** Identifies this repository's sources and contract version. */
  readonly #buildId: string;

  constructor(
    registry: Registry,
    installer: AppInstaller,
    checker: ContractChecker,
    packer: AppPacker,
    site: SiteBuilder,
    platform: PagePlatform | undefined,
    buildId: string,
  ) {
    this.#registry = registry;
    this.#installer = installer;
    this.#checker = checker;
    this.#packer = packer;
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
    if (this.#platform && unread.length === 0 && published?.input === input) return [await this.#unchanged(this.#platform, published), ...this.#stateStore(published.stores)];

    const apps: PackedApp[] = [];
    const stores: string[] = [];
    const failed = [...unread];
    for (const release of releases) {
      const outcome = await this.#take(release, apps, stores);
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
      if (same || !await this.#keep(name, version, apps, stores, outcomes)) lost.push(`${name}@${version}`);
    };
    for (const name of failed) await keepPublished(name);
    if (stores.length === 0) {
      // Only now, because the store can also be the version that users have.
      for (const name of this.#refuseData(apps, outcomes)) {
        failed.push(name);
        await keepPublished(name);
      }
      if (stores.length === 0) lost.push(...this.#refuseData(apps, outcomes));
    }
    return [...outcomes, ...this.#stateStore(stores), ...await this.#publish(apps, { input: failed.length === 0 ? input : '', stores }, published, lost)];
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

  /** Adds the release to `apps` if it complies, and to `stores` if it is a state store, also when the rest fails. */
  async #take(release: Release, apps: PackedApp[], stores: string[]): Promise<Outcome> {
    const subject = `${release.name}@${release.version}`;
    try {
      return await this.#installer.use(release, async (root) => {
        const { app, problems, compliant } = await this.#checker.check(await realpath(join(root, 'node_modules', release.name)));
        if (!app) return { subject, status: 'not an app', details: [] };
        if (compliant === undefined) return { subject, status: 'not compliant', details: problems };
        if (compliant.wiring.stateStore !== undefined) stores.push(subject);
        const packed = this.#packer.pack(root, release, compliant);
        apps.push(packed);
        return { subject, status: 'compliant', details: [packed.listed.pathUrl] };
      });
    } catch (error) {
      return { subject, status: 'failed', details: [(error as Error).message] };
    }
  }

  /** Takes out the apps that keep data, for when there is no store. Returns the names of their packages. */
  #refuseData(apps: PackedApp[], outcomes: Outcome[]): string[] {
    const refused = apps.filter(({ listed }) => listed.wiring.stateful.length > 0);
    for (const app of refused) {
      const { package: name, version, wiring } = app.listed;
      apps.splice(apps.indexOf(app), 1);
      const subject = `${name}@${version}`;
      const details = [`the app keeps data, in ${wiring.stateful.map((data) => data.name).join(', ')}, but no package is the state store`];
      outcomes[outcomes.findLastIndex((outcome) => outcome.subject === subject)] = { subject, status: 'failed', details };
    }
    return refused.map(({ listed }) => listed.package);
  }

  /** Takes the version that users have now instead of the latest one. Returns whether that worked. */
  async #keep(name: string, version: string, apps: PackedApp[], stores: string[], outcomes: Outcome[]): Promise<boolean> {
    const found: string[] = [];
    let outcome: Outcome;
    try {
      outcome = await this.#take(await this.#registry.release(name, version), apps, found);
    } catch (error) {
      outcome = { subject: `${name}@${version}`, status: 'failed', details: [(error as Error).message] };
    }
    const kept = outcome.status === 'compliant';
    outcomes.push(kept ? { ...outcome, details: ['users keep this version'] } : outcome);
    if (kept) {
      // Not the latest version, which may be a store too.
      const others = stores.filter((store) => !store.startsWith(`${name}@`));
      stores.splice(0, stores.length, ...others, ...found);
    }
    return kept;
  }

  async #publish(apps: PackedApp[], { input, stores }: Omit<PublishedPage, 'apps'>, published: PublishedPage | undefined, lost: string[]): Promise<Outcome[]> {
    // A fixed order, so that the same apps always give the same page.
    const sorted = apps.toSorted((a, b) => a.listed.name < b.listed.name ? -1 : 1);
    const versions = Object.fromEntries(sorted.map(({ listed }) => [listed.name, listed.version]));
    const files = this.#site.build(sorted);
    const details = [`${apps.length} apps, ${files.size} files`];
    if (!this.#platform) return [{ subject: 'the page', status: 'built', details: [...details, 'nothing was uploaded'] }];
    const subject = this.#platform.address;
    if (lost.length > 0) return [{ subject, status: 'failed', details: ['nothing was published, because these apps would disappear:', ...lost] }];
    // The store that users have stays in use, because another one does not have their data.
    if (stores.length > 1) return [{ subject, status: 'failed', details: ['nothing was published, because there is more than one state store'] }];
    try {
      const changed = await this.#platform.publish(files, { input, apps: versions, stores });
      const removed = Object.keys(published?.apps ?? {}).filter((name) => versions[name] === undefined);
      return [
        ...removed.map((name): Outcome => ({ subject: name, status: 'removed', details: ['there is no such app in the registry any more'] })),
        { subject, status: changed ? 'published' : 'up to date', details },
      ];
    } catch (error) {
      return [{ subject, status: 'failed', details: [(error as Error).message] }];
    }
  }

  /** The contract allows one store for all apps. Which one it should be is for a person to decide. */
  #stateStore(stores: readonly string[]): Outcome[] {
    if (stores.length === 0) return [];
    if (stores.length === 1) return [{ subject: stores[0], status: 'state store', details: ['keeps the data of all apps'] }];
    return [{ subject: 'state store', status: 'failed', details: ['only one package may take a StateStore, but these all do, so nothing is published until one is left:', ...stores] }];
  }

  #short(packageName: string): string {
    return packageName.slice(packageName.indexOf('/') + 1);
  }

  #hash(text: string): string {
    return createHash('sha256').update(text).digest('hex');
  }
}
