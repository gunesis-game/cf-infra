import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applicationBodies } from '../scripts/access.ts';
import { assertLiveAdmission } from '../scripts/cost-admission.ts';
import { CloudflareApi } from '../src/cloudflare-api.ts';
import { Report } from '../src/report.ts';
import { DeliveryRun } from './delivery-run.ts';
import { FakeCloudflare } from './fake-cloudflare.ts';

const [session, files, worker, subdomain, domains] = [
  'POST /workers/scripts/cf-infra/assets-upload-session',
  'POST /workers/assets/upload?base64=true',
  'PUT /workers/scripts/cf-infra',
  'POST /workers/scripts/cf-infra/subdomain',
  'PUT /workers/domains',
];
const [relay, relaySubdomain] = ['PUT /workers/scripts/cf-infra-relay', 'POST /workers/scripts/cf-infra-relay/subdomain'];

test('publishes the page with a compliant app, and does nothing the second time', async (t) => {
  const delivery = new DeliveryRun(t);
  const { cloudflare } = delivery;
  assert.deepEqual(await delivery.run(), [
    { subject: '@gunesis-game/demo@1.0.0', status: 'compliant', details: ['http://demo.localhost:4100/notes/'] },
    { subject: 'https://apps.gunesis.net', status: 'published', details: ['1 apps, 7 files'] },
  ]);
  // A new Worker gets no files until its own addresses are off, and only then the address that Access protects.
  assert.deepEqual(cloudflare.changes, [relay, relaySubdomain, worker, subdomain, session, files, files, worker, domains]);
  assert.equal(cloudflare.versions[0].metadata.assets, undefined);
  assert.deepEqual([cloudflare.script.enabled, cloudflare.script.previews_enabled], [false, false]);
  assert.deepEqual(cloudflare.domains, [{ hostname: 'apps.gunesis.net', service: 'cf-infra', enabled: true, previews_enabled: false }]);

  const { metadata, modules, files: page } = cloudflare.latest;
  assert.ok(modules.has(metadata.main_module));
  assert.deepEqual(metadata.bindings.slice(0, 3).map(({ name, text }) => [name, text]), [['ISSUER', 'https://team.cloudflareaccess.com'], ['AUDIENCE', 'tag1'], ['CHANNELS_AUDIENCE', 'tag2']]);
  assert.equal(page.get('/npm/@gunesis-game/demo.tgz')!.content, '@gunesis-game/demo');
  assert.match(metadata.assets.config._headers, /^\/\n  Cache-Control: .*no-transform\n/);
  assert.match(page.get('/index.html')!.type, /^text\/html/);
  assert.match(page.get('/page.js')!.type, /^text\/javascript/);
  assert.doesNotMatch(page.get('/bootstrap.ps1')!.content + page.get('/bootstrap.sh')!.content, /@@\w+@@/);

  cloudflare.changes.length = 0;
  assert.deepEqual(await delivery.statuses(), ['page: up to date']);
  assert.deepEqual([cloudflare.changes, delivery.installs], [[], ['demo@1.0.0']]);
});

test('uploads only what is new', async (t) => {
  const delivery = new DeliveryRun(t);
  const { cloudflare } = delivery;
  await delivery.run();
  cloudflare.changes.length = 0;
  cloudflare.packages = { demo: '1.1.0' };
  assert.deepEqual(await delivery.statuses(), ['demo@1.1.0: compliant', 'page: published']);
  assert.deepEqual(delivery.apps(), ['demo@1.1.0']);
  // The code of the app is the same, so the list is the only file that differs.
  assert.deepEqual(cloudflare.changes, [session, files, worker]);
  cloudflare.changes.length = 0;
  assert.equal((await delivery.statuses('b2')).at(-1), 'page: published');
  assert.deepEqual(cloudflare.changes, [session, worker]);
});

test('a declared path can never change the host', async (t) => {
  assert.deepEqual((await new DeliveryRun(t, { slashes: '1.0.0' }).run())[0].details, ['http://slashes.localhost:4100//other.example/']);
});

test('publishes apps that send messages and apps on a channel like any other', async (t) => {
  const delivery = new DeliveryRun(t, { sender: '1.0.0', 'subscriber-a': '1.0.0', 'subscriber-b': '1.0.0' });
  const outcomes = await delivery.run();
  assert.equal(new Report(outcomes).failed(), false);
  assert.deepEqual(delivery.apps(), ['sender@1.0.0', 'subscriber-a@1.0.0', 'subscriber-b@1.0.0']);
  const { apps } = JSON.parse(delivery.cloudflare.latest.files.get('/apps.json')!.content);
  assert.deepEqual(apps.map(({ wiring }) => wiring.channel?.name), [undefined, 'greetings', 'greetings']);
});

test('one bad package does not stop the others, and is tried again', async (t) => {
  const delivery = new DeliveryRun(t, { broken: '1.0.0', 'bad.name': '1.0.0', demo: '1.0.0', 'lib-x': '1.0.0', wrong: '1.0.0-bad' });
  delivery.broken.add('broken@1.0.0');
  const outcomes = await delivery.run();
  assert.deepEqual(delivery.brief(outcomes), [
    'bad.name@1.0.0: failed', 'broken@1.0.0: failed', 'demo@1.0.0: compliant', 'lib-x@1.0.0: not an app', 'wrong@1.0.0-bad: not compliant', 'page: published',
  ]);
  assert.equal(new Report(outcomes).failed(), true);
  assert.deepEqual(delivery.apps(), ['demo@1.0.0']);

  delivery.cloudflare.changes.length = 0;
  assert.equal((await delivery.statuses()).at(-1), 'page: up to date');
  assert.deepEqual(delivery.cloudflare.changes, []);
  delivery.broken.clear();
  await delivery.run();
  assert.deepEqual(delivery.apps(), ['broken@1.0.0', 'demo@1.0.0']);
});

test('users keep the version that works when an update does not', async (t) => {
  const delivery = new DeliveryRun(t, { demo: '1.0.0', other: '1.0.0', board: '1.0.0' });
  await delivery.run();
  delivery.cloudflare.packages = { demo: '2.0.0-bad', other: '1.1.0', board: '2.0.0' };
  delivery.broken.add('board@2.0.0');
  const outcomes = await delivery.run();
  assert.deepEqual(delivery.brief(outcomes), [
    'board@2.0.0: failed', 'demo@2.0.0-bad: not compliant', 'other@1.1.0: compliant',
    'board@1.0.0: compliant', 'demo@1.0.0: compliant', 'page: published',
  ]);
  assert.equal(new Report(outcomes).failed(), true);
  assert.deepEqual(delivery.apps(), ['board@1.0.0', 'demo@1.0.0', 'other@1.1.0']);

  // Nothing is published if that version cannot be had either.
  delivery.cloudflare.changes.length = 0;
  delivery.broken.add('demo@1.0.0');
  assert.equal((await delivery.statuses()).at(-1), 'page: failed');
  assert.deepEqual(delivery.cloudflare.changes, []);
});

test('removes an app whose package is gone, but not all of them at once', async (t) => {
  const delivery = new DeliveryRun(t, { demo: '1.0.0', other: '1.0.0' });
  await delivery.run();
  delivery.cloudflare.packages = { demo: '1.0.0' };
  assert.deepEqual(await delivery.statuses(), ['demo@1.0.0: compliant', 'other: removed', 'page: published']);
  assert.deepEqual(delivery.apps(), ['demo@1.0.0']);
  delivery.cloudflare.packages = {};
  await assert.rejects(delivery.run(), /lists no packages/);
});

test('changes nothing in a dry run', async (t) => {
  const delivery = new DeliveryRun(t, undefined, true);
  assert.deepEqual(await delivery.statuses(), ['demo@1.0.0: compliant', 'the page: built']);
  assert.deepEqual(delivery.cloudflare.changes, []);
});

test('uploads nothing unless Access protects the address exactly as set up', async (t) => {
  const delivery = new DeliveryRun(t);
  const { cloudflare } = delivery;
  const [policy, [app, channels]] = [cloudflare.policies[0], cloudflare.access];
  for (const policies of [[], [{ ...policy, decision: 'bypass' }], [{ ...policy, include: [{ everyone: {} }] }], [{ ...policy, require: [] }]]) {
    cloudflare.policies = policies;
    assert.match((await delivery.run()).at(-1)!.details[0], /Access does not protect apps\.gunesis\.net/);
  }
  cloudflare.policies = [policy];
  for (const access of [
    [], [app], [channels], [app, { ...channels, name: 'other' }], [app, { ...channels, oauth_configuration: app.oauth_configuration, policies: [] }], [app, channels, channels],
    ...[{ allowed_idps: [] }, { policies: [{ id: 'other' }] }, { aud: undefined }, { domain: 'other.gunesis.net' }].flatMap((wrong) => [[{ ...app, ...wrong }, channels], [app, { ...channels, ...wrong }]]),
    ...['https://program.test/*', 'http://program.test/back'].map((address) => [app, { ...channels, ...applicationBodies('google', 'p1', [address])[1] }]),
    [{ ...app, oauth_configuration: channels.oauth_configuration }, channels],
    [app, channels, { id: 'a3', name: 'other', domain: 'apps.gunesis.net/public' }], [app, channels, { id: 'a3', name: 'other', domain: '*.gunesis.net' }],
  ]) {
    cloudflare.access = access;
    assert.match((await delivery.run()).at(-1)!.details[0], /Access does not protect apps\.gunesis\.net/);
  }
  assert.deepEqual(cloudflare.changes, []);
});

test('uploads the Worker again for a new Access application', async (t) => {
  const delivery = new DeliveryRun(t);
  await delivery.run();
  for (const index of [0, 1]) {
    delivery.cloudflare.access[index].aud = 'new tag';
    assert.equal((await delivery.statuses()).at(-1), 'page: published');
    assert.equal(delivery.cloudflare.latest.metadata.bindings[index + 1].text, 'new tag');
  }
});

test('closes other addresses of the Worker, and stops at one that it cannot judge', async (t) => {
  const delivery = new DeliveryRun(t);
  const { cloudflare } = delivery;
  await delivery.run();
  cloudflare.changes.length = 0;
  cloudflare.script.enabled = true;
  cloudflare.domains = [];
  assert.deepEqual(await delivery.statuses(), ['page: up to date']);
  assert.deepEqual(cloudflare.changes, [subdomain, domains]);
  cloudflare.domains.push({ hostname: 'open.gunesis.net', service: 'cf-infra', enabled: true, previews_enabled: false });
  assert.match((await delivery.run())[0].details[0], /also has the address open\.gunesis\.net/);
});

test('never takes over a Worker or an address that it did not make', async (t) => {
  const delivery = new DeliveryRun(t);
  const { cloudflare } = delivery;
  cloudflare.domains = [{ hostname: 'apps.gunesis.net', service: 'someone', enabled: true, previews_enabled: false }];
  assert.match((await delivery.run()).at(-1)!.details[0], /belongs to the Worker someone/);
  // Checked before anything is created.
  assert.deepEqual(cloudflare.changes, []);
  cloudflare.scripts.push({ id: 'cf-infra', tags: [], enabled: true, previews_enabled: true });
  await assert.rejects(delivery.run(), /already exists, and delivery did not make it/);
  assert.deepEqual(cloudflare.changes, []);
});

test('publishes the relay without an address, and again only when it changed', async (t) => {
  const delivery = new DeliveryRun(t);
  const { cloudflare } = delivery;
  await delivery.run();
  const { metadata, modules } = cloudflare.relays[0];
  assert.deepEqual(metadata.exports, { RelayObject: { type: 'durable-object', storage: 'sqlite' } });
  assert.match(modules.get(metadata.main_module)!, /export class RelayObject/);
  assert.deepEqual(cloudflare.latest.metadata.bindings.at(-1), { type: 'durable_object_namespace', name: 'RELAY', class_name: 'RelayObject', script_name: 'cf-infra-relay' });
  assert.deepEqual(cloudflare.scripts.map(({ enabled, previews_enabled: previews }) => enabled || previews), [false, false]);

  // No package changed.
  cloudflare.changes.length = 0;
  assert.deepEqual(await delivery.statuses(), ['page: up to date']);
  assert.deepEqual(cloudflare.changes, []);
  cloudflare.relays[0].metadata.bindings.find(({ name }: { name: string }) => name === 'PUBLISHED').text = 'another version';
  assert.deepEqual(await delivery.statuses(), ['page: published']);
  assert.deepEqual(cloudflare.changes, [relay]);
  // The secrets of Google Drive go up as secrets, and a new one goes up again.
  const secrets = cloudflare.relays.at(-1)!.metadata.bindings.filter(({ type }: { type: string }) => type === 'secret_text');
  assert.deepEqual(secrets.map(({ name }: { name: string }) => name), ['GOOGLE_DRIVE_CLIENT_ID', 'GOOGLE_DRIVE_CLIENT_SECRET', 'DRIVE_SEAL_KEY']);
  assert.doesNotMatch(JSON.stringify(cloudflare.relays.at(-1)!.metadata.bindings.filter(({ type }: { type: string }) => type === 'plain_text')), /secret/);
  cloudflare.changes.length = 0;
  delivery.driveSecrets = { ...delivery.driveSecrets, DRIVE_SEAL_KEY: 'new key' };
  assert.deepEqual(await delivery.statuses(), ['page: published']);
  assert.deepEqual(cloudflare.changes, [relay]);

  cloudflare.domains.push({ hostname: 'relay.gunesis.net', service: 'cf-infra-relay', enabled: true, previews_enabled: false });
  assert.match((await delivery.run()).at(-1)!.details[0], /has the address relay\.gunesis\.net, but may have none/);
  cloudflare.domains.pop();
  cloudflare.scripts.find(({ id }) => id === 'cf-infra-relay')!.tags = [];
  assert.match((await delivery.run()).at(-1)!.details[0], /delivery did not make it/);
});

test('finishes a delivery that stopped halfway', async (t) => {
  for (const refuse of [relay, relaySubdomain, subdomain, session, files, domains]) {
    const delivery = new DeliveryRun(t);
    delivery.cloudflare.refuse = refuse;
    assert.equal((await delivery.statuses()).at(-1), 'page: failed', refuse);
    delivery.cloudflare.refuse = undefined;
    await delivery.run();
    assert.deepEqual(delivery.apps(), ['demo@1.0.0']);
    assert.deepEqual([delivery.cloudflare.script.enabled, delivery.cloudflare.domains.length], [false, 1]);
  }
});

test('the Cloudflare API class never writes what cost admission blocks', async () => {
  const cloudflare = new FakeCloudflare();
  const api = new CloudflareApi('acc', 'token', cloudflare.fetch);
  assert.deepEqual(await api.call('GET', '/workers/scripts'), []);
  for (const method of ['POST', 'PUT'] as const) await assert.rejects(api.call(method, '/workers/scripts/x', {}), /Cost admission blocked/);
  assert.deepEqual(cloudflare.changes, []);
});

test('the Cloudflare API class allows every write that the page needs', async (t) => {
  const delivery = new DeliveryRun(t);
  const { call } = delivery.cloudflare;
  delivery.cloudflare.call = (method, path, body, token) => {
    if (method !== 'GET') assertLiveAdmission(method, path, body);
    return call.call(delivery.cloudflare, method, path, body, token);
  };
  assert.equal((await delivery.statuses()).at(-1), 'page: published');
  // Nothing that costs money by itself, except the relay: no other storage and no schedules.
  assert.deepEqual([...new Set(delivery.cloudflare.latest.metadata.bindings.map(({ type }) => type))], ['plain_text', 'durable_object_namespace']);
  assert.deepEqual([...new Set(delivery.cloudflare.relays[0].metadata.bindings.map(({ type }) => type))], ['plain_text', 'secret_text']);
  assert.equal(delivery.cloudflare.latest.metadata.limits.cpu_ms, 10);
});

test('API failures name the error but never the token', async () => {
  const cloudflare = new FakeCloudflare();
  await assert.rejects(new CloudflareApi('acc', 'top-secret', cloudflare.fetch).call('GET', '/unknown'), (error: Error) =>
    /Authentication error \(10000\).*permission/.test(error.message) && !error.message.includes('top-secret'));
});

test('a report cannot contain workflow commands', () => {
  const report = new Report([{ subject: 'a', status: 'not compliant', details: ['x\n::error::y'] }]);
  assert.doesNotMatch(report.text(), /::/);
});
