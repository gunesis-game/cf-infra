import type { CloudflareApi } from './cloudflare-api.ts';
import type { WorkerCode } from './worker-code.ts';

/** One Worker of ours in Cloudflare. Delivery made it, and it has no address on workers.dev. */
export class WorkerScript {
  readonly name: string;
  readonly code: WorkerCode;
  readonly #api: Pick<CloudflareApi, 'call'>;
  readonly #cpuMs: number;
  readonly #ownTag = 'cf-infra-managed';
  readonly #compatibilityDate = '2026-12-01';

  /** `cpuMs` is the limit of each request. */
  constructor(api: Pick<CloudflareApi, 'call'>, name: string, code: WorkerCode, cpuMs: number) {
    this.#api = api;
    this.name = name;
    this.code = code;
    this.#cpuMs = cpuMs;
  }

  /** Everything that decides how the Worker runs, except its bindings. */
  get settings(): unknown[] {
    return [this.code.main, [...this.code.modules], this.#compatibilityDate, this.#cpuMs];
  }

  /** Fails if another Worker has the name. */
  async exists(): Promise<boolean> {
    const scripts = await this.#api.call('GET', '/workers/scripts') as { id: string; tags?: string[] | null }[];
    const worker = scripts.find(({ id }) => id === this.name);
    if (worker !== undefined && !worker.tags?.includes(this.#ownTag)) throw new Error(`a Worker named ${this.name} already exists, and delivery did not make it`);
    return worker !== undefined;
  }

  /** Its text variables, by name. Only call this when it exists. */
  async variables(): Promise<Record<string, string>> {
    const { bindings = [] } = await this.#api.call('GET', `/workers/scripts/${this.name}/settings`) as { bindings?: { type: string; name: string; text?: string }[] };
    return Object.fromEntries(bindings.filter(({ type }) => type === 'plain_text').map(({ name, text = '' }) => [name, text]));
  }

  /** `bindings` come after the variables, and `metadata` has what only this Worker has. */
  async upload(variables: Record<string, string>, bindings: object[], metadata: object): Promise<void> {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({
      main_module: this.code.main,
      compatibility_date: this.#compatibilityDate,
      tags: [this.#ownTag],
      bindings: [...Object.entries(variables).map(([name, text]) => ({ type: 'plain_text', name, text })), ...bindings],
      limits: { cpu_ms: this.#cpuMs },
      observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
      ...metadata,
    })], { type: 'application/json' }));
    for (const [module, code] of this.code.modules) form.append(module, new Blob([code], { type: 'application/javascript+module' }), module);
    await this.#api.call('PUT', `/workers/scripts/${this.name}`, form);
  }

  /** Turns off the addresses on workers.dev, which Access does not cover. */
  async closeOtherAddresses(): Promise<void> {
    const path = `/workers/scripts/${this.name}/subdomain`;
    const current = await this.#api.call('GET', path);
    if (current.enabled || current.previews_enabled) await this.#api.call('POST', path, { enabled: false, previews_enabled: false });
  }
}
