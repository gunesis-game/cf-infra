import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertLiveAdmission } from '../cost-admission.ts';

const closed = { enabled: false, previews_enabled: false };
const address = { hostname: 'apps.gunesis.net', service: 'cf-infra', enabled: true, previews_enabled: false };

test('allows only the page and the relay that the owner approved', () => {
  assertLiveAdmission('PUT', '/workers/scripts/cf-infra', new FormData());
  assertLiveAdmission('POST', '/workers/scripts/cf-infra/assets-upload-session', {});
  assertLiveAdmission('POST', '/workers/assets/upload?base64=true', new FormData());
  assertLiveAdmission('POST', '/workers/scripts/cf-infra/subdomain', closed);
  assertLiveAdmission('PUT', '/workers/domains', address);
  assertLiveAdmission('PUT', '/workers/scripts/cf-infra-relay', new FormData());
  assertLiveAdmission('POST', '/workers/scripts/cf-infra-relay/subdomain', closed);
});

test('refuses everything else', () => {
  for (const [method, path, body] of [
    ['PUT', '/workers/scripts/other'],
    ['POST', '/workers/scripts/cf-infra-relay/subdomain', { ...closed, enabled: true }],
    ['PUT', '/workers/scripts/cf-infra-relay/schedules', []],
    ['DELETE', '/workers/scripts/cf-infra-relay'],
    ['PUT', '/workers/domains', { ...address, service: 'cf-infra-relay' }],
    ['PUT', '/workers/scripts/cf-infra/schedules', []],
    ['DELETE', '/workers/scripts/cf-infra'],
    ['POST', '/workers/scripts/cf-infra/subdomain'],
    ['POST', '/workers/scripts/cf-infra/subdomain', { ...closed, enabled: true }],
    ['PUT', '/workers/domains', { ...address, hostname: 'other.gunesis.net' }],
    ['PUT', '/workers/domains', { ...address, service: 'other' }],
    ['PUT', '/workers/domains', { ...address, previews_enabled: true }],
    ['POST', '/storage/kv/namespaces', {}],
    ['POST', 'toString'],
  ] as [string, string, object?][]) assert.throws(() => assertLiveAdmission(method, path, body), /Cost admission blocked/, `${method} ${path}`);
});
