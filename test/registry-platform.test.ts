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
  };
  await assert.rejects(new RegistryPlatform(api).verify(), /exact, protected/);
});
