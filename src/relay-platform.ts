import { createHash } from 'node:crypto';
import type { CloudflareApi } from './cloudflare-api.ts';
import type { WorkerCode } from './worker-code.ts';
import { WorkerScript } from './worker-script.ts';

/**
 * Publishes the Worker that has the relay, a Durable Object. It gets no address, so only the binding of the page's
 * Worker reaches it. It is a Worker of its own, because uploading it ends every connection to the relay.
 */
export class RelayPlatform {
  readonly #api: Pick<CloudflareApi, 'call'>;
  readonly #script: WorkerScript;
  readonly #class = 'RelayObject';
  readonly #variables: Record<string, string>;
  readonly #secrets: Record<string, string>;

  /** `variables` and `secrets` are for Google Drive (src/relay/drive-secrets.ts). Secrets are never read back from Cloudflare. */
  constructor(api: Pick<CloudflareApi, 'call'>, code: WorkerCode, variables: Record<string, string>, secrets: Record<string, string>) {
    this.#api = api;
    this.#variables = variables;
    this.#secrets = secrets;
    // For one message. Cloudflare's default is 30 seconds.
    this.#script = new WorkerScript(api, 'cf-infra-relay', code, 1000);
  }

  /** How the Worker of the page reaches the relay. */
  get binding(): object {
    return { type: 'durable_object_namespace', name: 'RELAY', class_name: this.#class, script_name: this.#script.name };
  }

  /** Uploads the relay, unless it is already there. Returns whether it changed anything. */
  async publish(): Promise<boolean> {
    const exists = await this.#script.exists();
    const domains = await this.#api.call('GET', '/workers/domains') as { hostname: string; service: string }[];
    const domain = domains.find(({ service }) => service === this.#script.name);
    if (domain !== undefined) throw new Error(`the Worker ${this.#script.name} has the address ${domain.hostname}, but may have none; remove it by hand`);
    // A new secret has to go up too. Only a hash of all of it is kept, from which nobody can find a secret.
    const published = createHash('sha256').update(JSON.stringify([this.#script.settings, this.#variables, this.#secrets])).digest('hex');
    const same = exists && (await this.#script.variables()).PUBLISHED === published;
    const secrets = Object.entries(this.#secrets).map(([name, text]) => ({ type: 'secret_text', name, text }));
    if (!same) await this.#script.upload({ ...this.#variables, PUBLISHED: published }, secrets, { exports: { [this.#class]: { type: 'durable-object', storage: 'sqlite' } } });
    await this.#script.closeOtherAddresses();
    return !same;
  }
}
