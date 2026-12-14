import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { applicationBodies, applicationDifferences, channelsName, covers, googleProvider, host, isManagedPolicy, isReturnAddress, name as accessName } from '../scripts/access.ts';
import type { App } from '../scripts/access.ts';
import type { CloudflareApi } from './cloudflare-api.ts';
import type { PublishedPage } from './published-page.ts';
import type { RelayPlatform } from './relay-platform.ts';
import type { WorkerCode } from './worker-code.ts';

/**
 * Publishes the page in Cloudflare: one Worker with static files, at one address that Access already protects.
 * It never creates or changes anything of Access, and never deletes anything.
 */
export class PagePlatform {
  readonly address = `https://${host}`;
  readonly #api: Pick<CloudflareApi, 'call' | 'list'>;
  readonly #code: WorkerCode;
  readonly #relay: RelayPlatform;
  readonly #worker = 'cf-infra';
  readonly #ownTag = 'cf-infra-managed';
  /** The variable of the Worker that remembers what is published. */
  readonly #memory = 'PUBLISHED';
  /** Half of what Cloudflare allows for a variable. Enough for about 100 apps. */
  readonly #memoryLimit = 2500;
  readonly #compatibilityDate = '2026-12-01';
  /** The free plan's limit, so that the Worker cannot come to depend on the paid plan. */
  readonly #cpuMs = 10;
  /** `no-transform` is for the scripts that Cloudflare would add to the page, such as visitor statistics. The page does not allow them anyway. */
  readonly #headers = `/
  Cache-Control: public, max-age=0, must-revalidate, no-transform
/*
  Content-Security-Policy: default-src 'none'; img-src data:; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
/bootstrap.*
  Content-Disposition: attachment
`;
  readonly #types: Readonly<Record<string, string>> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
  };

  constructor(api: Pick<CloudflareApi, 'call' | 'list'>, code: WorkerCode, relay: RelayPlatform) {
    this.#api = api;
    this.#code = code;
    this.#relay = relay;
  }

  /** What users see now. Undefined if nothing is published yet. */
  async published(): Promise<PublishedPage | undefined> {
    const memory = await this.#remembered();
    if (memory === undefined) return undefined;
    const page = JSON.parse(memory) as PublishedPage;
    // A new Access application has another tag, so the Worker must be uploaded again although no package changed.
    return await this.#knows(await this.#access()) ? page : { ...page, input: '' };
  }

  /** Publishes the files, unless they and the rest are already there. Returns whether it changed anything. */
  async publish(files: ReadonlyMap<string, string | Buffer>, { input, apps }: PublishedPage): Promise<boolean> {
    const content = this.#hash(JSON.stringify([[...files].map(([path, file]) => [path, this.#hash(file)]), this.#code.main, [...this.#code.modules], this.#headers, this.#relay.binding]));
    const memory = JSON.stringify({ input, apps, content });
    if (Buffer.byteLength(memory) > this.#memoryLimit) throw new Error('the page has too many apps to remember, see #memoryLimit in src/page-platform.ts');
    const access = await this.#access();
    await this.#checkDomains();
    // First, because the Worker of the page needs it.
    const relayed = await this.#relay.publish();
    if (!await this.#exists()) {
      // A new Worker can have a workers.dev address, which Access does not cover. So it gets no files until that is off.
      await this.#upload(access, JSON.stringify({ input: '', apps: {} }));
    } else if (await this.#remembered() === memory && await this.#knows(access)) {
      await this.verify();
      return relayed;
    }
    await this.#closeOtherAddresses();
    await this.#upload(access, memory, await this.#uploadFiles(files));
    await this.#attach();
    return true;
  }

  /** Makes sure that the page is only reachable at its own address, and that Access protects that. Also updates the relay, and returns whether that was needed. */
  async verify(): Promise<boolean> {
    await this.#access();
    await this.#checkDomains();
    const relayed = await this.#relay.publish();
    await this.#closeOtherAddresses();
    await this.#attach();
    return relayed;
  }

  async #exists(): Promise<boolean> {
    const scripts = await this.#api.call('GET', '/workers/scripts') as { id: string; tags?: string[] | null }[];
    const worker = scripts.find(({ id }) => id === this.#worker);
    if (worker !== undefined && !worker.tags?.includes(this.#ownTag)) throw new Error(`a Worker named ${this.#worker} already exists, and delivery did not make it`);
    return worker !== undefined;
  }

  async #variables(): Promise<Record<string, string>> {
    if (!await this.#exists()) return {};
    const { bindings = [] } = await this.#api.call('GET', `/workers/scripts/${this.#worker}/settings`) as { bindings?: { type: string; name: string; text?: string }[] };
    return Object.fromEntries(bindings.filter(({ type }) => type === 'plain_text').map(({ name, text = '' }) => [name, text]));
  }

  async #remembered(): Promise<string | undefined> {
    return (await this.#variables())[this.#memory];
  }

  /** Whether the Worker checks tokens for the right applications. */
  async #knows(access: Record<string, string>): Promise<boolean> {
    const current = await this.#variables();
    return Object.entries(access).every(([name, value]) => current[name] === value);
  }

  /** What the Worker needs to check a token. Fails unless Access protects the address as the Setup Cloudflare workflow left it. */
  async #access(): Promise<Record<string, string>> {
    const google = googleProvider(await this.#api.list('/access/identity_providers', 100)).id;
    const policies = (await this.#api.list('/access/policies', 100)).filter(({ name }) => name === accessName);
    const policy = policies[0];
    const apps = (await this.#api.list('/access/apps', 100) as App[]).filter((app) => [accessName, channelsName].includes(app.name) || covers(app));
    // Like the email addresses, only the setup knows which ones there should be.
    const addresses: string[] = (apps.find(({ name }) => name === channelsName) as any)?.oauth_configuration?.dynamic_client_registration?.allowed_uris ?? [];
    const bodies = applicationBodies(google, policy?.id, addresses);
    const [page, channels] = bodies.map((body) => apps.find((app) => app.name === body.name && applicationDifferences(app, body).length === 0));
    const { auth_domain: team } = await this.#api.call('GET', '/access/organizations');
    const right = policies.length === 1 && isManagedPolicy(policy, google)
      && apps.length === bodies.length && addresses.every(isReturnAddress);
    if (!right || !page?.aud || !channels?.aud || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team)) {
      throw new Error(`Access does not protect ${host} as it should; run the Setup Cloudflare workflow`);
    }
    return { ISSUER: `https://${team}`, AUDIENCE: page.aud, CHANNELS_AUDIENCE: channels.aud };
  }

  /** Returns the token with which the files are attached to the Worker. Cloudflare only asks for files that it does not have. */
  async #uploadFiles(files: ReadonlyMap<string, string | Buffer>): Promise<string> {
    const byHash = new Map<string, { content: string | Buffer; type: string }>();
    const manifest: Record<string, { hash: string; size: number }> = {};
    for (const [path, content] of files) {
      const type = this.#types[extname(path)] ?? 'application/octet-stream';
      // With the type, because Cloudflare keeps that with the content.
      const hash = this.#hash(`${type}\n`, content).slice(0, 32);
      byHash.set(hash, { content, type });
      manifest[path] = { hash, size: Buffer.byteLength(content) };
    }
    const session = await this.#api.call('POST', `/workers/scripts/${this.#worker}/assets-upload-session`, { manifest });
    const buckets = session.buckets as string[][] ?? [];
    if (buckets.length === 0) return session.jwt;
    let finished: string | undefined;
    for (const hashes of buckets) {
      const form = new FormData();
      for (const hash of hashes) {
        const { content, type } = byHash.get(hash)!;
        form.append(hash, new Blob([Buffer.from(content).toString('base64')], { type }), hash);
      }
      const answer = await this.#api.call('POST', '/workers/assets/upload?base64=true', form, session.jwt);
      finished = answer?.jwt ?? finished;
    }
    if (finished === undefined) throw new Error('Cloudflare did not confirm that it has every file');
    return finished;
  }

  async #upload(access: Record<string, string>, memory: string, files?: string): Promise<void> {
    const variables = { ...access, [this.#memory]: memory };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({
      main_module: this.#code.main,
      compatibility_date: this.#compatibilityDate,
      tags: [this.#ownTag],
      bindings: [...Object.entries(variables).map(([name, text]) => ({ type: 'plain_text', name, text })), this.#relay.binding],
      limits: { cpu_ms: this.#cpuMs },
      observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
      ...(files === undefined ? {} : { assets: { jwt: files, config: { html_handling: 'auto-trailing-slash', not_found_handling: 'none', _headers: this.#headers } } }),
    })], { type: 'application/json' }));
    for (const [module, code] of this.#code.modules) form.append(module, new Blob([code], { type: 'application/javascript+module' }), module);
    await this.#api.call('PUT', `/workers/scripts/${this.#worker}`, form);
  }

  /** Access only covers the host name, so the Worker may not have any other address. */
  async #closeOtherAddresses(): Promise<void> {
    const path = `/workers/scripts/${this.#worker}/subdomain`;
    const current = await this.#api.call('GET', path);
    if (current.enabled || current.previews_enabled) await this.#api.call('POST', path, { enabled: false, previews_enabled: false });
  }

  async #checkDomains(): Promise<void> {
    for (const { hostname, service } of await this.#domains()) {
      if (hostname === host && service !== this.#worker) throw new Error(`${host} belongs to the Worker ${service}; review it by hand`);
      if (hostname !== host && service === this.#worker) throw new Error(`the Worker ${service} also has the address ${hostname}, which Access may not protect; remove it by hand`);
    }
  }

  async #attach(): Promise<void> {
    const current = (await this.#domains()).find(({ hostname }) => hostname === host);
    if (current === undefined || current.enabled === false || current.previews_enabled) {
      await this.#api.call('PUT', '/workers/domains', { hostname: host, service: this.#worker, enabled: true, previews_enabled: false });
    }
  }

  async #domains(): Promise<{ hostname: string; service: string; enabled?: boolean; previews_enabled?: boolean }[]> {
    return this.#api.call('GET', '/workers/domains');
  }

  #hash(...parts: (string | Buffer)[]): string {
    const hash = createHash('sha256');
    for (const part of parts) hash.update(part);
    return hash.digest('hex');
  }
}
