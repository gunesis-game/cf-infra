import type { CloudflareApi } from './cloudflare-api.ts';
import type { DeployedWorker } from './deployed-worker.ts';

/**
 * Provisions what a delivered app needs in Cloudflare: a KV namespace, a Worker, and Cloudflare Access in
 * front of it. Every step looks first and only creates what is missing. Nothing is ever deleted.
 */
export class WorkerPlatform {
  readonly #api: CloudflareApi;
  /** A reusable Access policy that a person creates, because it decides who may sign in. */
  readonly #policyName: string;
  readonly #compatibilityDate = '2026-12-01';
  /** The free plan's limit, so that an app cannot come to depend on the paid plan. */
  readonly #cpuMs = 10;

  constructor(api: CloudflareApi, policyName: string) {
    this.#api = api;
    this.#policyName = policyName;
  }

  async workers(): Promise<DeployedWorker[]> {
    const scripts = await this.#api.call('GET', '/workers/scripts') as { id: string; tag: string; tags?: string[] | null }[];
    return scripts.map(({ id, tag, tags }) => ({ name: id, id: tag, tags: tags ?? [] }));
  }

  /** Uploads a new version of the Worker. A new Worker has no URL until it is published. */
  async upload(name: string, modules: Map<string, string>, mainModule: string, tags: string[], message: string): Promise<DeployedWorker> {
    // Checked first, so that a missing policy does not leave a Worker behind that cannot be published.
    await this.#policy();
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
  async publish(worker: DeployedWorker): Promise<string> {
    const apps = await this.#api.list('/access/apps', 100);
    const isProtected = apps.some(({ destinations }) =>
      destinations?.some((destination: Record<string, unknown>) => destination.type === 'worker' && destination.worker_id === worker.id));
    if (!isProtected) {
      await this.#api.call('POST', '/access/apps', {
        type: 'self_hosted',
        name: `cf-infra: ${worker.name}`,
        destinations: [{ type: 'worker', worker_id: worker.id }],
        policies: [{ id: await this.#policy(), precedence: 1 }],
      });
    }
    const current = await this.#api.call('GET', `/workers/scripts/${worker.name}/subdomain`);
    if (!current.enabled || current.previews_enabled) {
      await this.#api.call('POST', `/workers/scripts/${worker.name}/subdomain`, { enabled: true, previews_enabled: false });
    }
    const { subdomain } = await this.#api.call('GET', '/workers/subdomain');
    return `https://${worker.name}.${subdomain}.workers.dev`;
  }

  async #namespace(worker: string): Promise<string> {
    const title = `cf-infra-${worker}`;
    const namespaces = await this.#api.list('/storage/kv/namespaces', 100);
    const { id } = namespaces.find((namespace) => namespace.title === title)
      ?? await this.#api.call('POST', '/storage/kv/namespaces', { title });
    return id;
  }

  async #policy(): Promise<string> {
    const policies = await this.#api.list('/access/policies', 100);
    const policy = policies.find(({ name }) => name === this.#policyName);
    if (policy?.decision !== 'allow') {
      throw new Error(`the account has no reusable Access policy named "${this.#policyName}" with the action Allow, see "Setup" in README.md`);
    }
    return policy.id;
  }
}
