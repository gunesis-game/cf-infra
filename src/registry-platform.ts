import { RegistryEdge } from './registry-edge.ts';
import type { SignIn } from './launcher/sign-in.ts';
import { registryHeaders } from '../scripts/registry-headers.ts';
import { applicationBody, applicationDifferences, covers, emails, googleProvider, isManagedPolicy, name as policyName } from '../scripts/access.ts';
import type { App } from '../scripts/access.ts';
import type { CloudflareApi } from './cloudflare-api.ts';
import type { RegistryAssetPlan } from './registry-asset-plan.ts';

/** Read-only preflight and a proposed assets-only upload. Every mutation still goes through cost admission. */
export class RegistryPlatform {
  readonly #api: Pick<CloudflareApi, 'call' | 'list' | 'workerRoutes'>;
  readonly #worker = 'cf-infra-packages';
  readonly #host = 'packages.gunesis.net';
  readonly #tag = 'cf-infra-managed';
  constructor(api: Pick<CloudflareApi, 'call' | 'list' | 'workerRoutes'>) { this.#api = api; }

  async verify(): Promise<void> {
    const google = googleProvider(await this.#api.list('/access/identity_providers', 100)).id;
    const policies = (await this.#api.list('/access/policies', 100)).filter(p => p.name === policyName);
    if (policies.length !== 1 || !policies[0].id || policies[0].reusable !== true || !isManagedPolicy(policies[0], google)) throw new Error('Registry requires the existing managed Access policy');
    const [policy] = policies;
    for (const rule of policy.include) {
      const address = rule.email.email;
      if (address.includes('*') || emails(address).length !== 1) throw new Error('Registry requires explicit email addresses');
    }
    const apps = await this.#api.list('/access/apps', 100) as App[];
    const covering = apps.filter(app => app.name === this.#worker || covers(app, this.#host));
    const [app] = covering;
    const expected = { ...applicationBody(google, policy.id), name: this.#worker, domain: this.#host, destinations: [{ type: 'public', uri: this.#host }] };
    if (covering.length !== 1 || !app.id || !app.aud || apps.some(other => other !== app && other.aud === app.aud) ||
        app.options_preflight_bypass !== false || app.destinations?.length !== 1 ||
        (app.self_hosted_domains ?? []).some(domain => domain !== this.#host) ||
        applicationDifferences(app, expected).length) throw new Error('Registry requires an exact, protected Managed OAuth application');
    const scripts = await this.#api.call('GET', '/workers/scripts') as { id: string; tags?: string[] }[];
    const workers = scripts.filter(s => s.id === this.#worker);
    if (workers.length !== 1 || !Array.isArray(workers[0].tags) || !workers[0].tags.includes(this.#tag)) throw new Error('Registry Worker must first be provisioned without private assets');
    const subdomain = await this.#api.call('GET', '/workers/scripts/' + this.#worker + '/subdomain');
    if (subdomain.enabled !== false || subdomain.previews_enabled !== false) throw new Error('Registry public preview addresses must be disabled');
    const domains = await this.#api.call('GET', '/workers/domains');
    const matching = domains.filter((domain: { hostname: string; service: string }) =>
      domain.service === this.#worker || domain.hostname.toLowerCase().replace(/\.$/, '') === this.#host);
    const [domain] = matching;
    if (matching.length !== 1 || domain.hostname !== this.#host || domain.service !== this.#worker ||
        domain.environment !== 'production' || domain.zone_name !== 'gunesis.net' || !domain.zone_id ||
        domain.enabled !== true || domain.previews_enabled !== false) throw new Error('Registry requires one protected production domain');
    const routes = await this.#api.workerRoutes(domain.zone_id);
    if (routes.some(route => route.script === this.#worker || covers({ id: '', name: '', domain: route.pattern }, this.#host))) {
      throw new Error('Unexpected Worker route for the registry');
    }
  }

  async verifyEdge(plan: Pick<RegistryAssetPlan, 'bytesAt'>, name: string, session: Pick<SignIn, 'registryToken'>, fetcher: typeof fetch): Promise<void> {
    await this.verify();
    await new RegistryEdge(session, fetcher).verifyRelease(plan, name);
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
      assets: { jwt, config: { html_handling: 'none', not_found_handling: 'none', _headers: registryHeaders } },
    })], { type: 'application/json' }));
    await this.#api.call('PUT', path, form);
    return true;
  }
}
