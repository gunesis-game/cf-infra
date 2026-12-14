import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emails, googleProvider, returnAddresses } from '../access.ts';
import { CloudflareSetup } from '../setup-cloudflare.ts';

/** An in-memory account with the domain and the Google provider, and nothing else. */
class Account {
  readonly changes: string[] = [];
  readonly log: string[] = [];
  settings: Record<string, string> = { websockets: 'off', always_use_https: 'off', min_tls_version: '1.0' };
  zones = [{ id: 'z', name: 'gunesis.net', status: 'active' }];
  policies: any[] = [];
  apps: any[] = [];
  ignoreWrites = false;

  async call(method: string, path: string, body?: any): Promise<any> {
    const { pathname } = new URL(path, 'https://api.test');
    if (method !== 'GET') this.changes.push(`${method} ${pathname}`);
    if (pathname === '/zones') return this.zones;
    const setting = /^\/zones\/z\/settings\/(.+)$/.exec(pathname)?.[1];
    if (setting) {
      if (method === 'PATCH' && !this.ignoreWrites) this.settings[setting] = body.value;
      return { id: setting, value: this.settings[setting] };
    }
    const [, kind, id] = /^\/accounts\/acc\/access\/(\w+)(?:\/(.+))?$/.exec(pathname) ?? [];
    if (kind === 'identity_providers') return [{ id: 'g', name: 'Google', type: 'google' }];
    const items = kind === 'policies' ? this.policies : this.apps;
    if (method === 'POST') items.push({ id: `${kind}${items.length + 1}`, ...body });
    if (method === 'PUT') items[items.findIndex((item) => item.id === id)] = { id, ...body };
    return method === 'GET' ? structuredClone(items) : items.at(-1);
  }

  run(users = 'ann@example.com, Bob@example.com', addresses = ''): Promise<void> {
    this.changes.length = 0;
    return new CloudflareSetup('acc', this.call.bind(this), (line) => this.log.push(line)).run(users, addresses);
  }
}

test('email addresses must be explicit, and the Google provider unambiguous', () => {
  assert.deepEqual(emails('B@example.com,a@example.com, b@example.com'), ['a@example.com', 'b@example.com']);
  for (const input of ['', '*', '@example.com', 'a@example.com,', '*@example.com']) assert.throws(() => emails(input));
  assert.throws(() => googleProvider([]));
  assert.throws(() => googleProvider([{ id: 'x', name: 'Google', type: 'google' }, { id: 'y', name: 'Google', type: 'google' }]));
});

test('sets up an empty account, and changes nothing the second time', async () => {
  const account = new Account();
  await account.run();
  assert.deepEqual(account.settings, { websockets: 'on', always_use_https: 'on', min_tls_version: '1.2' });
  assert.deepEqual(account.policies.map(({ name, include, require }) => ({ name, include, require })), [
    { name: 'cf-infra-apps', include: [{ email: { email: 'ann@example.com' } }, { email: { email: 'bob@example.com' } }], require: [{ login_method: { id: 'g' } }] },
  ]);
  assert.deepEqual(account.apps.map((app) => [app.name, app.domain, app.allowed_idps, app.policies, app.oauth_configuration.enabled]), [
    ['cf-infra-apps', 'apps.gunesis.net', ['g'], [{ id: 'policies1', precedence: 1 }], true],
    ['cf-infra-channels', 'apps.gunesis.net/channels/*', ['g'], [{ id: 'policies1', precedence: 1 }], true],
  ]);
  await account.run();
  assert.deepEqual(account.changes, []);
});

test('adds and removes people when the list changes', async () => {
  const account = new Account();
  await account.run();
  await account.run('carol@example.com');
  assert.deepEqual(account.changes, ['PUT /accounts/acc/access/policies/policies1']);
  assert.deepEqual(account.policies[0].include, [{ email: { email: 'carol@example.com' } }]);
});

test('takes the return addresses of programs only for the channels', async () => {
  const account = new Account();
  const allowed = () => account.apps.map((app) => app.oauth_configuration.dynamic_client_registration.allowed_uris);
  await account.run();
  assert.deepEqual(allowed(), [[], []]);
  await account.run(undefined, 'https://b.test/back, https://a.test/back');
  assert.deepEqual(account.changes, ['PUT /accounts/acc/access/apps/apps2']);
  assert.deepEqual(allowed(), [[], ['https://a.test/back', 'https://b.test/back']]);
  await account.run();
  assert.deepEqual(allowed(), [[], []]);
  assert.doesNotMatch(account.log.join('\n'), /\.test/);
  for (const wrong of ['http://a.test/back', 'https://a.test/*', 'https://*.test/', 'https://u@a.test/', 'https://', 'a.test', 'https://a.test/back,', 'https://a.test/ b']) {
    assert.throws(() => returnAddresses(wrong), undefined, wrong);
    await assert.rejects(account.run(undefined, wrong), (error: Error) => /^ACCESS_RETURN_ADDRESSES/.test(error.message) && !error.message.includes(wrong));
    assert.deepEqual(account.changes, []);
  }
});

test('corrects its own application', async () => {
  for (const [change, field] of [
    [{ allowed_idps: [] }, 'allowed_idps'],
    [{ policies: [{ id: 'policies1' }, { id: 'other' }] }, 'policies'],
    [{ oauth_configuration: { enabled: false } }, 'oauth_configuration'],
    [{ destinations: [{ type: 'public', uri: 'apps.gunesis.net', overrides: [{ path: '/open' }] }] }, 'destinations'],
  ] as const) {
    for (const [index, address] of ['apps.gunesis.net', 'apps.gunesis.net/channels/*'].entries()) {
      const account = new Account();
      await account.run();
      Object.assign(account.apps[index], change);
      await account.run();
      assert.deepEqual(account.changes, [`PUT /accounts/acc/access/apps/apps${index + 1}`], field);
      assert.ok(account.log.includes(`Changed  ${address}: corrected ${field}`));
    }
  }
});

test('refuses what it did not create', async () => {
  for (const address of ['apps.gunesis.net', 'apps.gunesis.net/open', 'apps.gunesis.net/channels/*', '*.gunesis.net', '*.net']) {
    const account = new Account();
    account.apps.push({ id: 'x', name: 'other', type: 'self_hosted', domain: address });
    await assert.rejects(account.run(), /another Access application/, address);
    assert.equal(account.apps.length, 1);
  }
  const open = new Account();
  open.policies.push({ id: 'x', name: 'cf-infra-apps', decision: 'allow', include: [{ everyone: {} }], require: [], exclude: [] });
  await assert.rejects(open.run(), /review it by hand/);
  const unrelated = new Account();
  unrelated.apps.push({ id: 'x', name: 'other', type: 'self_hosted', domain: 'example.com' });
  await unrelated.run();
});

test('changes nothing when the input or the domain is not right', async () => {
  for (const users of ['', 'a@example.com,', Array.from({ length: 26 }, (_, index) => `u${index}@example.com`).join()]) {
    const account = new Account();
    await assert.rejects(account.run(users), /ACCESS_USER_EMAILS/);
    assert.deepEqual(account.changes, []);
  }
  const account = new Account();
  account.zones = [];
  await assert.rejects(account.run(), /not an active domain/);
  assert.deepEqual(account.changes, []);
});

test('keeps a stricter TLS version, and notices when a change was not made', async () => {
  const strict = new Account();
  strict.settings.min_tls_version = '1.3';
  await strict.run();
  assert.equal(strict.settings.min_tls_version, '1.3');
  const broken = new Account();
  broken.ignoreWrites = true;
  await assert.rejects(broken.run(), /does not show it afterwards/);
});

test('never shows an email address', async () => {
  const account = new Account();
  await account.run();
  await account.run('carol@example.com');
  assert.doesNotMatch(account.log.join('\n'), /@|\b(carol|ann|bob)\b/i);
  await assert.rejects(account.run('carol@example.com, wrong'), (error: Error) => !/carol|wrong/.test(error.message));
});
