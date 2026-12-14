import { createHash } from 'node:crypto';
import type { CloudflareApi } from './cloudflare-api.ts';
import type { WorkerCode } from './worker-code.ts';

/**
 * Publishes the Worker that has the relay, a Durable Object. It gets no address, so only the binding of the page's
 * Worker reaches it. It is a Worker of its own, because uploading it ends every connection to the relay.
 */
export class RelayPlatform {
  readonly #api: Pick<CloudflareApi, 'call'>;
  readonly #code: WorkerCode;
  readonly #centralComputer: string;
  readonly #worker = 'cf-infra-relay';
  readonly #class = 'RelayObject';
  readonly #ownTag = 'cf-infra-managed';
  readonly #compatibilityDate = '2026-12-01';
  /** For one message. Cloudflare's default is 30 seconds. */
  readonly #cpuMs = 1000;

  /** Takes the public key of the computer that gets the questions of the apps. Empty as long as there is none. */
  constructor(api: Pick<CloudflareApi, 'call'>, code: WorkerCode, centralComputer: string) {
    if (!/^(?:[\w-]{43})?$/.test(centralComputer)) throw new Error('CENTRAL_COMPUTER is not a key; copy what the launcher shows after "This computer:"');
    this.#api = api;
    this.#code = code;
    this.#centralComputer = centralComputer;
  }

  /** How the Worker of the page reaches the relay. */
  get binding(): object {
    return { type: 'durable_object_namespace', name: 'RELAY', class_name: this.#class, script_name: this.#worker };
  }

  /** Uploads the relay, unless it is already there. Returns whether it changed anything. */
  async publish(): Promise<boolean> {
    const scripts = await this.#api.call('GET', '/workers/scripts') as { id: string; tags?: string[] | null }[];
    const worker = scripts.find(({ id }) => id === this.#worker);
    if (worker !== undefined && !worker.tags?.includes(this.#ownTag)) throw new Error(`a Worker named ${this.#worker} already exists, and delivery did not make it`);
    const domains = await this.#api.call('GET', '/workers/domains') as { hostname: string; service: string }[];
    const domain = domains.find(({ service }) => service === this.#worker);
    if (domain !== undefined) throw new Error(`the Worker ${this.#worker} has the address ${domain.hostname}, but may have none; remove it by hand`);
    const variables = {
      CENTRAL_COMPUTER: this.#centralComputer,
      PUBLISHED: createHash('sha256').update(JSON.stringify([this.#code.main, [...this.#code.modules], this.#compatibilityDate, this.#cpuMs])).digest('hex'),
    };
    const same = worker !== undefined && await this.#has(variables);
    if (!same) await this.#upload(variables);
    const path = `/workers/scripts/${this.#worker}/subdomain`;
    const address = await this.#api.call('GET', path);
    if (address.enabled || address.previews_enabled) await this.#api.call('POST', path, { enabled: false, previews_enabled: false });
    return !same;
  }

  async #has(variables: Record<string, string>): Promise<boolean> {
    const { bindings = [] } = await this.#api.call('GET', `/workers/scripts/${this.#worker}/settings`) as { bindings?: { name: string; text?: string }[] };
    return Object.entries(variables).every(([name, text]) => bindings.some((binding) => binding.name === name && binding.text === text));
  }

  async #upload(variables: Record<string, string>): Promise<void> {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({
      main_module: this.#code.main,
      compatibility_date: this.#compatibilityDate,
      tags: [this.#ownTag],
      bindings: Object.entries(variables).map(([name, text]) => ({ type: 'plain_text', name, text })),
      exports: { [this.#class]: { type: 'durable-object', storage: 'sqlite' } },
      limits: { cpu_ms: this.#cpuMs },
      observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
    })], { type: 'application/json' }));
    for (const [module, code] of this.#code.modules) form.append(module, new Blob([code], { type: 'application/javascript+module' }), module);
    await this.#api.call('PUT', `/workers/scripts/${this.#worker}`, form);
  }
}
