import { CloudflareApi } from '../src/cloudflare-api.ts';
import { RegistryAssetPlan } from '../src/registry-asset-plan.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applicationBody } from '../scripts/access.ts';
import { RegistryPlatform } from '../src/registry-platform.ts';
import { assertLiveAdmission } from '../scripts/cost-admission.ts';

test('registry mutations remain outside the approved production exceptions', () => {
  assert.throws(() => assertLiveAdmission('POST', '/workers/scripts/cf-infra-packages/assets-upload-session'), /Cost admission blocked/);
  assert.throws(() => assertLiveAdmission('PUT', '/workers/scripts/cf-infra-packages'), /Cost admission blocked/);
});

test('preflight rejects missing registry Access before making any mutation', async () => {
  const api = {
    list: async (path: string) => path.endsWith('identity_providers') ? [{ id: 'google', name: 'Google', type: 'google' }] : path.endsWith('policies') ? [{ id: 'policy', name: 'cf-infra-apps', reusable: true, decision: 'allow', include: [{ email: { email: 'user@example.com' } }], require: [{ login_method: { id: 'google' } }], exclude: [] }] : [{ id: 'page', aud: 'page', ...applicationBody('google', 'policy') }],
    call: async () => { throw new Error('Unexpected API call'); },
    workerRoutes: async () => { throw new Error('Unexpected route read'); },
  };
  const platform = new RegistryPlatform(api);
  await assert.rejects(platform.verify(), /exact, protected/);
  await assert.rejects(platform.verifyEdge({ bytesAt: () => Buffer.from('{}') }, '@gunesis-game/demo',
    { registryToken: async () => assert.fail('Unexpected credential read') }, async () => assert.fail('Unexpected edge request')), /exact, protected/);
});

const worker = 'cf-infra-packages';
const host = 'packages.gunesis.net';
const zone = 'a'.repeat(32);

function account() {
  const policy = { id: 'policy', name: 'cf-infra-apps', reusable: true, decision: 'allow',
    include: [{ email: { email: 'user@example.com' } }], require: [{ login_method: { id: 'google' } }], exclude: [] };
  const app = { ...structuredClone(applicationBody('google', policy.id)), name: worker, domain: host,
    id: 'registry', aud: 'registry', options_preflight_bypass: false, self_hosted_domains: [host],
    destinations: [{ type: 'public', uri: host }] };
  const apps = [app];
  const domains = [{ hostname: host, service: worker, zone_name: 'gunesis.net', zone_id: zone, environment: 'production', enabled: true, previews_enabled: false }];
  const routes: { script: string; pattern: string }[] = [];
  const subdomain = { enabled: false, previews_enabled: false };
  const reads: Record<string, unknown> = {
    '/workers/scripts': [{ id: worker, tags: ['cf-infra-managed'] }],
    ['/workers/scripts/' + worker + '/subdomain']: subdomain,
    '/workers/domains': domains,
  };
  const api = {
    list: async (path: string) => path.endsWith('identity_providers') ? [{ id: 'google', name: 'Google', type: 'google' }] : path.endsWith('policies') ? [policy] : apps,
    call: async (method: string, path: string) => {
      assert.equal(method, 'GET');
      assert.ok(Object.hasOwn(reads, path));
      return reads[path];
    },
    workerRoutes: async (id: string) => {
      assert.equal(id, zone);
      return routes;
    },
  };
  return { api, policy, app, apps, subdomain, domains, routes };
}

test('only the protected production domain with a dedicated OAuth audience passes', async () => {
  const state = account();
  state.routes.push({ script: 'other', pattern: 'other.gunesis.net/*' });
  await new RegistryPlatform(state.api).verify();
});

const unsafe: Record<string, (state: ReturnType<typeof account>) => void> = {
  'wildcard email': s => { s.policy.include[0].email.email = '*@example.com'; },
  'inline policy': s => { s.policy.reusable = false; },
  'disabled OAuth': s => { s.app.oauth_configuration.enabled = false; },
  'preflight bypass': s => { s.app.options_preflight_bypass = true; },
  'alternate Access hostname': s => { s.app.self_hosted_domains.push('other.gunesis.net'); },
  'wildcard path policy': s => { s.apps.push({ ...s.app, name: 'other', id: 'other', aud: 'other', domain: '*.gunesis.net/path', destinations: [], self_hosted_domains: [] }); },
  'shared audience': s => { s.apps.push({ ...s.app, name: 'page', id: 'page', domain: 'apps.gunesis.net', destinations: [], self_hosted_domains: [] }); },
  'preview URL': s => { s.subdomain.previews_enabled = true; },
  'duplicate domain': s => { s.domains.push(s.domains[0]); },
  'unconfirmed preview state': s => { Reflect.deleteProperty(s.domains[0], 'previews_enabled'); },
  'staging address': s => { s.domains[0].environment = 'staging'; },
  'another Worker intercepting registry paths': s => { s.routes.push({ script: 'other', pattern: 'https://*.gunesis.net/private/*' }); },
  'registry exposed in another zone': s => { s.routes.push({ script: worker, pattern: 'other.example.org/*' }); },
};
for (const [reason, change] of Object.entries(unsafe)) {
  test('refuses before upload for ' + reason, async () => {
    const state = account();
    change(state);
    await assert.rejects(new RegistryPlatform(state.api).publish(new RegistryAssetPlan()), /Registry requires|Registry public preview|Unexpected Worker route/);
  });
}

test('reads every account zone and rejects partial or failed route inventories', async () => {
  let partial = false;
  let denied = false;
  const other = 'b'.repeat(32);
  const api = new CloudflareApi('account', 'fixture', async (url, init) => {
    assert.equal(init?.method, 'GET');
    assert.equal(init.redirect, 'error');
    const path = new URL(String(url));
    if (path.pathname.endsWith('/zones')) {
      assert.equal(path.searchParams.get('account.id'), 'account');
      return Response.json({ success: true, result: [zone, other].map(id => ({ id, account: { id: 'account' }, name: id === zone ? 'gunesis.net' : 'example.org' })),
        result_info: { total_count: 2, total_pages: partial ? 2 : 1 } });
    }
    if (path.pathname.includes(other) && denied) return Response.json({ success: false }, { status: 403 });
    return Response.json({ success: true, result: path.pathname.includes(other) ? [{ pattern: 'example.org/*', script: worker }] : [] });
  });
  assert.equal((await api.workerRoutes(zone))[0].script, worker);
  partial = true;
  await assert.rejects(api.workerRoutes(zone), /Incomplete/);
  partial = false;
  denied = true;
  await assert.rejects(api.workerRoutes(zone), /403/);
});
