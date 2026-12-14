import assert from 'node:assert/strict';
import { test } from 'node:test';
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
    { subject: 'https://apps.gunesis.net', status: 'published', details: ['1 apps, 6 files'] },
  ]);
  // A new Worker gets no files until its own addresses are off, and only then the address that Access protects.
  assert.deepEqual(cloudflare.changes, [relay, relaySubdomain, worker, subdomain, session, files, files, worker, domains]);
  assert.equal(cloudflare.versions[0].metadata.assets, undefined);
  assert.deepEqual([cloudflare.script.enabled, cloudflare.script.previews_enabled], [false, false]);
  assert.deepEqual(cloudflare.domains, [{ hostname: 'apps.gunesis.net', service: 'cf-infra', enabled: true, previews_enabled: false }]);

  const { metadata, modules, files: page } = cloudflare.latest;
  assert.ok(modules.has(metadata.main_module));
  assert.deepEqual(metadata.bindings.slice(0, 2).map(({ name, text }) => [name, text]), [['ISSUER', 'https://team.cloudflareaccess.com'], ['AUDIENCE', 'tag']]);
  const { launcher, apps } = JSON.parse(page.get('/apps.json')!.content);
  assert.equal(launcher, undefined);
  assert.equal(apps[0].file, undefined);
  assert.equal(page.get('/bootstrap.sh')!.content, 'sh native');
  assert.equal(page.get('/bootstrap.ps1')!.content, 'ps native');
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

test('refuses an app that keeps data if there is no central app, also in a dry run', async (t) => {
  for (const dryRun of [false, true]) {
    assert.deepEqual((await new DeliveryRun(t, { demo: '1.0.0', stateful: '1.0.0' }, dryRun).run())[1], {
      subject: '@gunesis-game/stateful@1.0.0', status: 'failed', details: ['the app keeps data, in Greetings, but there is no central app'],
    });
  }
});

test('publishes an app that keeps data together with the central app, whichever comes first', async (t) => {
  for (const central of ['a-central', 'central']) {
    const delivery = new DeliveryRun(t, { [central]: '1.0.0', stateful: '1.0.0' });
    const outcomes = await delivery.run();
    assert.equal(new Report(outcomes).failed(), false);
    assert.deepEqual(delivery.brief(outcomes).slice(-2), [`${central}@1.0.0: central app`, 'page: published']);
    assert.deepEqual(delivery.apps().toSorted(), [`${central}@1.0.0`, 'stateful@1.0.0'].toSorted());
    const { apps } = JSON.parse(delivery.cloudflare.latest.files.get('/apps.json')!.content);
    assert.deepEqual(apps.find(({ name }) => name === 'stateful').wiring.stateful.map(({ name }) => name), ['Greetings']);
    assert.deepEqual(await delivery.statuses(), ['page: up to date', `${central}@1.0.0: central app`]);
  }
});

test('never takes the central app away from the apps that need it', async (t) => {
  const delivery = new DeliveryRun(t, { stateful: '1.0.0', central: '1.0.0' });
  await delivery.run();
  delivery.cloudflare.changes.length = 0;
  // The central app is gone, then there are two.
  for (const packages of [{ stateful: '1.0.0' }, { stateful: '1.1.0' }, { stateful: '1.0.0', central: '1.0.0', 'a-central': '1.0.0' }]) {
    delivery.cloudflare.packages = packages as Record<string, string>;
    const outcomes = await delivery.run();
    assert.equal(delivery.brief(outcomes).at(-1), 'page: failed');
    assert.deepEqual([delivery.cloudflare.changes, delivery.apps()], [[], ['central@1.0.0', 'stateful@1.0.0']]);
  }
  // An update of the central app that cannot be installed leaves the old one, which is enough.
  delivery.cloudflare.packages = { stateful: '1.1.0', central: '2.0.0' };
  delivery.broken.add('central@2.0.0');
  assert.equal((await delivery.statuses()).at(-1), 'page: published');
  assert.deepEqual(delivery.apps(), ['central@1.0.0', 'stateful@1.1.0']);
});

test('publishes nothing if no computer is chosen for the central app', async (t) => {
  const delivery = new DeliveryRun(t, { demo: '1.0.0', central: '1.0.0' });
  delivery.hostKey = '';
  const { status, details } = (await delivery.run()).at(-1)!;
  assert.equal(status, 'failed');
  assert.match(details[0], /no computer is chosen for the central app/);
  assert.deepEqual(delivery.cloudflare.changes, []);
  // Every computer runs the other apps. The list says which one runs this one.
  delivery.hostKey = 'c'.repeat(43);
  assert.equal((await delivery.statuses()).at(-1), 'page: published');
  const { apps } = JSON.parse(delivery.cloudflare.latest.files.get('/apps.json')!.content);
  assert.deepEqual(apps.map(({ name, computer }) => [name, computer]), [['central', delivery.hostKey], ['demo', undefined]]);
});

test('names the central app, also when nothing changed', async (t) => {
  const delivery = new DeliveryRun(t, { demo: '1.0.0', central: '1.0.0' });
  assert.deepEqual((await delivery.statuses()).slice(-2), ['central@1.0.0: central app', 'page: published']);
  assert.deepEqual(await delivery.statuses(), ['page: up to date', 'central@1.0.0: central app']);
});

test('fails and names both packages if there are two central apps', async (t) => {
  for (const dryRun of [false, true]) {
    const delivery = new DeliveryRun(t, { 'central-a': '1.0.0', 'central-b': '2.0.0' }, dryRun);
    for (let count = 0; count < 2; count++) {
      const outcomes = await delivery.run();
      const { status, details } = outcomes.find(({ subject }) => subject === 'central app')!;
      assert.deepEqual([status, details.slice(1)], ['failed', ['@gunesis-game/central-a@1.0.0', '@gunesis-game/central-b@2.0.0']]);
      assert.equal(new Report(outcomes).failed(), true);
    }
  }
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
  const delivery = new DeliveryRun(t, { demo: '1.0.0', other: '1.0.0', central: '1.0.0' });
  await delivery.run();
  delivery.cloudflare.packages = { demo: '2.0.0-bad', other: '1.1.0', central: '2.0.0' };
  delivery.broken.add('central@2.0.0');
  const outcomes = await delivery.run();
  assert.deepEqual(delivery.brief(outcomes), [
    'central@2.0.0: failed', 'demo@2.0.0-bad: not compliant', 'other@1.1.0: compliant',
    'central@1.0.0: compliant', 'demo@1.0.0: compliant', 'central@1.0.0: central app', 'page: published',
  ]);
  assert.equal(new Report(outcomes).failed(), true);
  assert.deepEqual(delivery.apps(), ['central@1.0.0', 'demo@1.0.0', 'other@1.1.0']);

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
  const [policy, app] = [cloudflare.policies[0], cloudflare.access[0]];
  for (const policies of [[], [{ ...policy, decision: 'bypass' }], [{ ...policy, include: [{ everyone: {} }] }], [{ ...policy, require: [] }]]) {
    cloudflare.policies = policies;
    assert.match((await delivery.run()).at(-1)!.details[0], /Access does not protect apps\.gunesis\.net/);
  }
  cloudflare.policies = [policy];
  for (const access of [
    [], [{ ...app, allowed_idps: [] }], [{ ...app, policies: [{ id: 'other' }] }], [{ ...app, aud: undefined }], [{ ...app, domain: 'other.gunesis.net' }],
    [app, { id: 'a2', name: 'other', domain: 'apps.gunesis.net/public' }], [app, { id: 'a2', name: 'other', domain: '*.gunesis.net' }],
  ]) {
    cloudflare.access = access;
    assert.match((await delivery.run()).at(-1)!.details[0], /Access does not protect apps\.gunesis\.net/);
  }
  assert.deepEqual(cloudflare.changes, []);
});

test('uploads the Worker again for a new Access application', async (t) => {
  const delivery = new DeliveryRun(t);
  await delivery.run();
  delivery.cloudflare.access[0].aud = 'new tag';
  assert.equal((await delivery.statuses()).at(-1), 'page: published');
  assert.equal(delivery.cloudflare.latest.metadata.bindings[1].text, 'new tag');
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

test('publishes the relay without an address, and again only for another key', async (t) => {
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
  delivery.hostKey = 'k'.repeat(43);
  // The list can name the key too, so everything is made again.
  assert.deepEqual(await delivery.statuses(), ['demo@1.0.0: compliant', 'page: published']);
  assert.deepEqual(await delivery.statuses(), ['page: up to date']);
  assert.deepEqual(cloudflare.changes.filter((change) => change === relay), [relay]);
  assert.equal(cloudflare.relays[1].metadata.bindings[0].text, delivery.hostKey);
  delivery.hostKey = 'HOST_KEY=k';
  await assert.rejects(delivery.run(), /is not a key/);

  delivery.hostKey = '';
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

test('the real client never writes what cost admission blocks', async () => {
  const cloudflare = new FakeCloudflare();
  const api = new CloudflareApi('acc', 'token', cloudflare.fetch);
  assert.deepEqual(await api.call('GET', '/workers/scripts'), []);
  for (const method of ['POST', 'PUT'] as const) await assert.rejects(api.call(method, '/workers/scripts/x', {}), /Cost admission blocked/);
  assert.deepEqual(cloudflare.changes, []);
});

test('the real client allows every write that the page needs', async (t) => {
  const delivery = new DeliveryRun(t);
  const { call } = delivery.cloudflare;
  delivery.cloudflare.call = (method, path, body, token) => {
    if (method !== 'GET') assertLiveAdmission(method, path, body);
    return call.call(delivery.cloudflare, method, path, body, token);
  };
  assert.equal((await delivery.statuses()).at(-1), 'page: published');
  // Nothing that costs money by itself, except the relay: no other storage and no schedules.
  assert.deepEqual([...new Set(delivery.cloudflare.latest.metadata.bindings.map(({ type }) => type))], ['plain_text', 'durable_object_namespace']);
  assert.deepEqual([...new Set(delivery.cloudflare.relays[0].metadata.bindings.map(({ type }) => type))], ['plain_text']);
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
