import { applicationBody, applicationDifferences, googleProvider, isManagedPolicy, name as policyName } from '../scripts/access.ts';
import type { App } from '../scripts/access.ts';
import type { CloudflareApi } from './cloudflare-api.ts';
import type { RegistryAssetPlan } from './registry-asset-plan.ts';

/** Read-only preflight and a proposed assets-only upload. Every mutation still goes through cost admission. */
export class RegistryPlatform {
  readonly #api: Pick<CloudflareApi, 'call' | 'list'>;
  readonly #worker = 'cf-infra-packages';
  readonly #host = 'packages.gunesis.net';
  readonly #tag = 'cf-infra-managed';
  constructor(api: Pick<CloudflareApi, 'call' | 'list'>) { this.#api = api; }

  async verify(): Promise<void> {
    const google = googleProvider(await this.#api.list('/access/identity_providers', 100)).id;
    const policies = (await this.#api.list('/access/policies', 100)).filter(p => p.name === policyName);
    if (policies.length !== 1 || !isManagedPolicy(policies[0], google)) throw new Error('Registry requires the existing managed Access policy');
    const apps = await this.#api.list('/access/apps', 100) as App[];
    const covering = apps.filter(app => [app.domain, ...(app.self_hosted_domains ?? []), ...(app.destinations ?? []).map(d => d.uri)].some(address => {
      const host = address?.replace(/^https?:\/\//, '').split(/[/:]/)[0].toLowerCase();
      return host && new RegExp('^' + host.split('*').map(p => p.replaceAll('.', '\\.')).join('.*') + '$').test(this.#host);
    }));
    const expected = { ...applicationBody(google, policies[0].id), name: this.#worker, domain: this.#host, destinations: [{ type: 'public', uri: this.#host }] };
    if (covering.length !== 1 || !covering[0].aud || applicationDifferences(covering[0], expected).length) throw new Error('Registry requires an exact, protected Managed OAuth application');
    const scripts = await this.#api.call('GET', '/workers/scripts') as { id: string; tags?: string[] }[];
    const worker = scripts.find(s => s.id === this.#worker);
    if (!worker?.tags?.includes(this.#tag)) throw new Error('Registry Worker must first be provisioned without private assets');
    const subdomain = await this.#api.call('GET', '/workers/scripts/' + this.#worker + '/subdomain');
    if (subdomain.enabled !== false || subdomain.previews_enabled !== false) throw new Error('Registry public preview addresses must be disabled');
    const domains = await this.#api.call('GET', '/workers/domains') as { hostname: string; service: string; enabled?: boolean; previews_enabled?: boolean }[];
    if (domains.some(d => (d.service === this.#worker && d.hostname !== this.#host) || (d.hostname === this.#host && d.service !== this.#worker))) throw new Error('Registry has an unexpected domain');
    if (!domains.some(d => d.hostname === this.#host && d.service === this.#worker && d.enabled !== false && !d.previews_enabled)) throw new Error('Registry protected custom domain must first be attached');
    // Zone routes are not covered by the account custom-domain API. Live admission remains closed
    // until provisioning also establishes that no alternative zone routes can reach this Worker.
  }

  async publish(plan: RegistryAssetPlan): Promise<boolean> {
    await this.verify();
    const path = '/workers/scripts/' + this.#worker;
    const settings = await this.#api.call('GET', path + '/settings');
    const tag = 'snapshot-' + plan.digest;
    if (settings.tags?.includes(tag)) return false;
    const session = await this.#api.call('POST', path + '/assets-upload-session', { manifest: plan.manifest });
    if (typeof session.jwt !== 'string' || !Array.isArray(session.buckets)) throw new Error('Invalid registry upload session');
    let jwt = session.buckets.length === 0 ? session.jwt : undefined;
    const seen = new Set<string>();
    for (const bucket of session.buckets) {
      if (!Array.isArray(bucket) || !bucket.length || bucket.some(hash => typeof hash !== 'string' || seen.has(hash))) throw new Error('Invalid registry upload bucket');
      const form = plan.bucket(bucket);
      for (const hash of bucket) seen.add(hash);
      const answer = await this.#api.call('POST', '/workers/assets/upload?base64=true', form, session.jwt);
      if (typeof answer?.jwt === 'string') jwt = answer.jwt;
    }
    if (!jwt) throw new Error('Registry upload incomplete');
    await this.verify();
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({
      compatibility_date: '2026-12-01',
      tags: [this.#tag, tag],
      assets: { jwt, config: { html_handling: 'none', not_found_handling: 'none', _headers: '/*\n  Cache-Control: private, no-cache\n  X-Content-Type-Options: nosniff\n' } },
    })], { type: 'application/json' }));
    await this.#api.call('PUT', path, form);
    return true;
  }
}
