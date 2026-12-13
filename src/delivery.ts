import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppInstaller } from './app-installer.ts';
import type { ContractChecker } from './contract-checker.ts';
import type { DeployedWorker } from './deployed-worker.ts';
import type { Outcome } from './outcome.ts';
import type { Registry } from './registry.ts';
import type { Release } from './release.ts';
import type { WorkerBuilder } from './worker-builder.ts';
import type { WorkerPlatform } from './worker-platform.ts';

/** Scans the registry, checks every package against the contract, and delivers the ones that comply. */
export class Delivery {
  readonly #registry: Registry;
  readonly #installer: AppInstaller;
  readonly #checker: ContractChecker;
  readonly #builder: WorkerBuilder;
  /** Absent in a dry run. */
  readonly #platform: WorkerPlatform | undefined;
  /** Identifies this repository's host, builder and contract version. */
  readonly #buildId: string;
  readonly #ownTag = 'cf-infra-managed';
  /** Remembers which package is the state store, because an unchanged package is not checked again. */
  readonly #storeTag = 'state-store';
  /** Half of the 50 custom Access applications on the free plan, the tightest limit per app. */
  readonly #workerLimit = 25;

  constructor(
    registry: Registry,
    installer: AppInstaller,
    checker: ContractChecker,
    builder: WorkerBuilder,
    platform: WorkerPlatform | undefined,
    buildId: string,
  ) {
    this.#registry = registry;
    this.#installer = installer;
    this.#checker = checker;
    this.#builder = builder;
    this.#platform = platform;
    this.#buildId = buildId;
  }

  async run(): Promise<Outcome[]> {
    const packages = await this.#registry.packages();
    const workers = new Map((await this.#platform?.workers() ?? []).map((worker) => [worker.name, worker]));
    const outcomes: Outcome[] = [];
    const stores: string[] = [];
    // One at a time: the count of Workers must be right, and the Cloudflare API has a rate limit.
    for (const name of packages) {
      try {
        outcomes.push(await this.#deliver(await this.#registry.latest(name), workers, stores));
      } catch (error) {
        outcomes.push({ subject: name, status: 'failed', details: [(error as Error).message] });
      }
    }
    return [...outcomes, ...this.#stateStore(stores), ...this.#orphans(packages, workers)];
  }

  /** Adds the package to `stores` if it is a state store, also when the rest of its delivery fails. */
  async #deliver(release: Release, workers: Map<string, DeployedWorker>, stores: string[]): Promise<Outcome> {
    const subject = `${release.name}@${release.version}`;
    const workerName = this.#workerName(release.name);
    const existing = workers.get(workerName);
    const owned = existing?.tags.includes(this.#packageTag(release.name)) ?? false;
    const origin = await this.#platform?.origin(workerName);
    // The address is part of the Worker, so it must be built again when the address changes.
    const buildTag = `build:${this.#hash(`${release.integrity}\n${this.#buildId}\n${origin}`)}`;
    if (this.#platform && origin && existing && owned && existing.tags.includes(buildTag)) {
      if (existing.tags.includes(this.#storeTag)) stores.push(subject);
      await this.#platform.publish(existing);
      return { subject, status: 'up to date', details: [origin] };
    }

    return this.#installer.use(release, async (root) => {
      const { app, problems, compliant } = await this.#checker.check(await realpath(join(root, 'node_modules', release.name)));
      if (!app) return { subject, status: 'not an app', details: [] };
      if (compliant === undefined) return { subject, status: 'not compliant', details: problems };
      if (compliant.stateStore !== undefined) stores.push(subject);
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workerName)) throw new Error(`"${workerName}" cannot be the name of a Worker`);
      const address = new URL(origin ?? compliant.pathUrl);
      // Not resolved against the origin, because a path such as "//other.example/" would replace the host.
      address.pathname = compliant.pathUrl.pathname;
      const modules = this.#builder.build(root, compliant, address);
      if (!this.#platform) return { subject, status: 'compliant', details: [`${modules.size} modules; nothing was uploaded`] };
      if (existing && !owned) throw new Error(`the Worker ${workerName} already exists and does not belong to this package`);
      if (!existing && workers.size >= this.#workerLimit) throw new Error(`the account already has ${workers.size} Workers, the limit for staying far below the free plan`);
      const tags = [this.#ownTag, this.#packageTag(release.name), buildTag, ...(compliant.stateStore === undefined ? [] : [this.#storeTag])];
      const worker = await this.#platform.upload(workerName, modules, this.#builder.mainModule, tags, subject);
      workers.set(workerName, worker);
      await this.#platform.publish(worker);
      return { subject, status: 'delivered', details: [address.href] };
    });
  }

  /** The contract allows one store for all apps. Which one it should be is for a person to decide. */
  #stateStore(stores: string[]): Outcome[] {
    if (stores.length === 0) return [];
    if (stores.length === 1) return [{ subject: stores[0], status: 'state store', details: ['nothing runs it yet, so apps that keep data are still refused'] }];
    return [{ subject: 'state store', status: 'failed', details: ['only one package may implement StateStore, but these all do; none of them is used:', ...stores] }];
  }

  /** Workers whose package is gone. Deleting them is left to a person. */
  #orphans(packages: string[], workers: Map<string, DeployedWorker>): Outcome[] {
    const known = new Set(packages.map((name) => this.#packageTag(name)));
    return [...workers.values()]
      .filter(({ tags }) => tags.includes(this.#ownTag) && !tags.some((tag) => known.has(tag)))
      .map(({ name }) => ({ subject: name, status: 'orphaned', details: ['its package is no longer in the registry; delete the Worker by hand if it is not needed'] }));
  }

  #workerName(packageName: string): string {
    return `cf-infra-${packageName.slice(packageName.indexOf('/') + 1)}`;
  }

  #packageTag(packageName: string): string {
    return `package:${packageName}`;
  }

  #hash(text: string): string {
    return createHash('sha256').update(text).digest('hex');
  }
}
