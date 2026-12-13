import { isDeepStrictEqual } from 'node:util';
import { googleProvider, isManagedPolicy } from '../scripts/access.ts';
import type { CloudflareApi } from './cloudflare-api.ts';
import type { DeployedWorker } from './deployed-worker.ts';

/**
 * Provisions what a delivered app needs in Cloudflare: a KV namespace, a Worker, and Cloudflare Access in
 * front of it. Every step looks first and only creates what is missing. Nothing is ever deleted.
 */
export class WorkerPlatform {
  readonly #api: Pick<CloudflareApi, 'call' | 'list'>;
  /** Created with the Setup Access policy workflow, because the owner decides who may sign in. */
  readonly #policyName: string;
  readonly #compatibilityDate = '2026-12-01';
  /** The free plan's limit, so that an app cannot come to depend on the paid plan. */
  readonly #cpuMs = 10;

  constructor(api: Pick<CloudflareApi, 'call' | 'list'>, policyName: string) {
    this.#api = api;
    this.#policyName = policyName;
  }

  async workers(): Promise<DeployedWorker[]> {
    const scripts = await this.#api.call('GET', '/workers/scripts') as { id: string; tag: string; tags?: string[] | null }[];
    return scripts.map(({ id, tag, tags }) => ({ name: id, id: tag, tags: tags ?? [] }));
  }

  /** Where a Worker with this name is, or will be once it is published. */
  async origin(name: string): Promise<string> {
    const { subdomain } = await this.#api.call('GET', '/workers/subdomain');
    return `https://${name}.${subdomain}.workers.dev`;
  }

  /** Uploads a new version of the Worker. A new Worker has no URL until it is published. */
  async upload(name: string, modules: Map<string, string>, mainModule: string, tags: string[], message: string): Promise<DeployedWorker> {
    // Checked first, so that a missing policy does not leave a Worker behind that cannot be published.
    await this.#access();
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({
      main_module: mainModule,
      compatibility_date: this.#compatibilityDate,
      bindings: [{ type: 'kv_namespace', name: 'KV', namespace_id: await this.#namespace(name) }],
      tags,
      annotations: { 'workers/message': message },
      limits: { cpu_ms: this.#cpuMs },
      observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
    })], { type: 'application/json' }));
    for (const [module, code] of modules) form.append(module, new Blob([code], { type: 'application/javascript+module' }), module);
    await this.#api.call('PUT', `/workers/scripts/${name}`, form);
    const worker = (await this.workers()).find((candidate) => candidate.name === name);
    if (worker === undefined) throw new Error(`Cloudflare does not list ${name} after its upload`);
    return worker;
  }

  /** Puts Access in front of the Worker, and only then gives it a URL. */
  async publish(worker: DeployedWorker): Promise<void> {
    await this.#protect(worker);
    const current = await this.#api.call('GET', `/workers/scripts/${worker.name}/subdomain`);
    if (!current.enabled || current.previews_enabled) {
      await this.#api.call('POST', `/workers/scripts/${worker.name}/subdomain`, { enabled: true, previews_enabled: false });
    }
  }

  /** Creates the Access application, or makes sure that the existing one is as strict as a new one. */
  async #protect(worker: DeployedWorker): Promise<void> {
    const { google, policy } = await this.#access();
    const apps = (await this.#api.list('/access/apps', 100)).filter(({ name, destinations }) =>
      name === worker.name
      || destinations?.some((destination: Record<string, unknown>) => destination.type === 'worker' && destination.worker_id === worker.id));
    if (apps.length === 0) {
      await this.#api.call('POST', '/access/apps', {
        type: 'self_hosted',
        name: worker.name,
        destinations: [{ type: 'worker', worker_id: worker.id }],
        allowed_idps: [google],
        auto_redirect_to_identity: true,
        policies: [{ id: policy, precedence: 1 }],
      });
      return;
    }
    const [app] = apps;
    const matches = apps.length === 1
      && app.type === 'self_hosted'
      && app.destinations?.length === 1
      && app.destinations[0].type === 'worker'
      && app.destinations[0].worker_id === worker.id
      && isDeepStrictEqual(app.allowed_idps, [google])
      && isDeepStrictEqual(app.policies?.map(({ id }: { id: string }) => id), [policy]);
    if (!matches) throw new Error(`the Access application of ${worker.name} was changed or is not unique; review it by hand`);
  }

  /** The KV namespace has the same name as the Worker. */
  async #namespace(title: string): Promise<string> {
    const namespaces = await this.#api.list('/storage/kv/namespaces', 100);
    const { id } = namespaces.find((namespace) => namespace.title === title)
      ?? await this.#api.call('POST', '/storage/kv/namespaces', { title });
    return id;
  }

  /** The IDs of the existing Google provider and of the approved policy. Never creates or changes either. */
  async #access(): Promise<{ google: string; policy: string }> {
    const google = googleProvider(await this.#api.list('/access/identity_providers', 100)).id;
    const policies = (await this.#api.list('/access/policies', 100)).filter(({ name }) => name === this.#policyName);
    if (policies.length !== 1 || !isManagedPolicy(policies[0], google)) {
      throw new Error(`the account has no Google-only reusable Access policy named "${this.#policyName}"; create it with the Setup Access policy workflow`);
    }
    return { google, policy: policies[0].id };
  }
}
