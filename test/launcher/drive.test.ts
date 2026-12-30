import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Computer } from './computer.ts';

const own = { headers: { 'sec-fetch-site': 'same-origin' } };

/** An app that keeps what the browser sends to it in the files of the user, and also tries the channel `drive` itself. */
const journal = {
  'src/journal.ts': "import type { UserFiles } from '../config/user-files.ts';\n\nexport interface Journal extends UserFiles {}\n",
  'src/drive.ts': "import type { StateProducer } from '../config/state-producer.ts';\n\nexport interface Drive extends StateProducer<'drive'> {}\n",
  'src/app.ts': `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { Drive } from './drive.ts';
import type { Journal } from './journal.ts';

export class App implements Bootstrap {
  readonly #journal: Journal;
  readonly #drive: Drive;

  constructor(journal: Journal, drive: Drive) {
    this.#journal = journal;
    this.#drive = drive;
  }

  async handle(context: Context): Promise<Response> {
    const url = new URL(context.request.url);
    const path = url.searchParams.get('path') ?? 'note.md';
    try {
      if (url.searchParams.has('drive')) return await this.#drive.produce(context, '{"changes":{"after":0}}\\n') ?? new Response('nobody');
      if (url.searchParams.has('list')) return Response.json(await this.#journal.list(context));
      if (url.searchParams.has('remove')) return new Response(String(await this.#journal.remove(context, path)));
      if (context.request.method === 'POST') {
        const size = url.searchParams.get('size');
        await this.#journal.write(context, path, size === null ? await context.request.text() : 'x'.repeat(Number(size)));
        return new Response('written');
      }
      const text = await this.#journal.read(context, path);
      return new Response(text?.length === 10_000_000 ? 'ten million' : text ?? 'none');
    } catch (error) {
      return new Response(\`\${(error as { reason?: string }).reason ?? 'no reason'}: \${(error as Error).message}\`, { status: 500 });
    }
  }
}
`,
};

test('connects Google Drive right after the sign-in, and an app keeps files of the user in it', async (t) => {
  const computer = await Computer.start(t);
  const { google } = computer.page.relay;
  await computer.publish([await computer.app(undefined, 'demo', journal)]);
  const page = await computer.open();
  assert.match(page, /Google Drive is connected/);
  // This computer only has the sealed copy, not Google's tokens.
  const kept = readFileSync(join(computer.home, 'drive.json'), 'utf8');
  assert.doesNotMatch(kept, /g-refresh|g-access/);

  await computer.enter();
  const send = async (query: string, init: RequestInit = {}): Promise<[number, string]> => {
    const { status, text } = await computer.browser.send(computer.url(`/notes/${query}`), { ...init, ...own });
    return [status, text];
  };
  assert.deepEqual(await send(''), [200, 'none']);
  assert.deepEqual(await send('', { method: 'POST', body: 'tea' }), [200, 'written']);
  assert.deepEqual(await send(''), [200, 'tea']);
  assert.ok(google.files.has('tea'));
  assert.deepEqual(await send('?list'), [200, '[{"path":"note.md","size":3}]']);
  // In parts, as large as the contract allows, and not larger.
  assert.deepEqual(await send('?path=big/x.txt&size=10000000', { method: 'POST' }), [200, 'written']);
  assert.deepEqual(await send('?path=big/x.txt'), [200, 'ten million']);
  assert.deepEqual(await send('?path=big/x.txt&size=10000001', { method: 'POST' }), [500, 'no reason: a text has at most 10 000 000 bytes as UTF-8']);
  assert.deepEqual(await send('?path=Big', { method: 'POST' }), [500, 'no reason: "Big" is not a path of a file: parts joined by "/", each with at most 32 lowercase letters, digits and single hyphens, with at most one extension']);
  assert.deepEqual(await send('?remove&path=big/x.txt'), [200, 'undefined']);
  assert.deepEqual(await send('?list'), [200, '[{"path":"note.md","size":3}]']);
  // The app cannot use Google Drive in another way, nor reach the files of other apps.
  const [status, text] = await send('?drive');
  assert.equal(status, 500);
  assert.match(text, /^no reason: the channel "drive" gave no answer: only the launcher sends to the channel "drive"/);

  // A new connection brings the sealed copy, so Drive goes on without the user.
  computer.page.dropConnections();
  google.expire();
  // The launcher waits a second before it connects again.
  await wait(1100);
  rmSync(join(computer.home, 'contents'), { recursive: true });
  assert.deepEqual(await send(''), [200, 'tea']);
  assert.equal(google.renewals, 1);
});

test('the apps work when the user says no to Drive, and Drive can be connected later', async (t) => {
  const computer = await Computer.start(t);
  const { google } = computer.page.relay;
  await computer.publish([await computer.app(undefined, 'demo', journal)]);
  google.refuse = true;
  const page = await computer.open();
  assert.match(page, /Google Drive is not connected/);
  assert.ok(!existsSync(join(computer.home, 'drive.json')));
  await computer.enter();
  const refused = await computer.browser.send(computer.url('/notes/'), { method: 'POST', body: 'tea', ...own });
  assert.deepEqual([refused.status, refused.text], [500, 'not-allowed: the files are not available: not-allowed']);

  // A link from another website cannot finish it.
  assert.equal((await computer.browser.open(computer.local('/drive-connected?code=g-code-1&state=made-up'))).status, 502);
  google.refuse = false;
  const later = await computer.browser.open(computer.local('/drive'));
  assert.match(later.text, /Google Drive is connected/);
  assert.equal((await computer.browser.send(computer.url('/notes/'), { method: 'POST', body: 'tea', ...own })).status, 200);
  // When the Drive is full, the app is told so, and can still read.
  google.files.space = 5;
  const full = await computer.browser.send(computer.url('/notes/?path=more'), { method: 'POST', body: 'more tea', ...own });
  assert.deepEqual([full.status, full.text], [500, 'full: the files are not available: full']);
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'tea');
});

test('a launch takes the user to Google again when what they agreed to has ended', async (t) => {
  const computer = await Computer.start(t);
  const { google } = computer.page.relay;
  let consents = 0;
  const consent = google.consent.bind(google);
  google.consent = (address) => {
    consents++;
    return consent(address);
  };
  const file = join(computer.home, 'drive.json');
  const app = await computer.app(undefined, 'demo', journal);
  await computer.publish([app]);
  await computer.open();
  await computer.enter();
  assert.equal((await computer.browser.send(computer.url('/notes/'), { method: 'POST', body: 'tea', ...own })).status, 200);
  const first = readFileSync(file, 'utf8');
  assert.equal(consents, 1);

  // While it works, and when Google cannot be asked, a launch goes straight to the apps.
  assert.match(await computer.open(), /Google Drive is connected/);
  google.drive = () => new Response(null, { status: 500 });
  assert.match(await computer.open(), /Google Drive is connected/);
  google.drive = undefined;
  assert.equal(consents, 1);

  await computer.stop();
  google.revoke();
  assert.match(await computer.open(), /Google Drive is connected/);
  assert.equal(consents, 2);
  assert.notEqual(readFileSync(file, 'utf8'), first);
  await computer.enter();
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'tea');

  // Also when the launch updates the launcher, which then restarts itself.
  await computer.stop();
  google.revoke();
  const next = await Computer.pack(computer.page, computer.port, { newer: true });
  await computer.publish([app], next);
  const { text } = await computer.run();
  await computer.browser.open(computer.address(text)).catch(() => {});
  const log = (): string => readFileSync(join(computer.home, 'logs/launcher.log'), 'utf8');
  for (let count = 0; !log().includes('after an update of the launcher'); count++) {
    assert.ok(count < 100);
    await wait(100);
  }
  assert.match(await computer.settled(), /Google Drive is connected/);
  assert.equal(consents, 3);

  // Also when the launcher was running already. Someone who says no is not asked at every launch.
  google.revoke();
  google.refuse = true;
  assert.match(await computer.open(), /Google Drive is not connected/);
  assert.equal(consents, 4);
  assert.ok(!existsSync(file));
  assert.match(await computer.open(), /Google Drive is not connected/);
  assert.equal(consents, 4);
});

test('goes to Google after a sign-in only when the launcher has updated itself', async (t) => {
  const computer = await Computer.start(t);
  const { google } = computer.page.relay;
  const app = await computer.app(undefined, 'demo', journal);
  await computer.publish([app]);
  await computer.open();
  await computer.stop();
  const log = (): string => readFileSync(join(computer.home, 'logs/launcher.log'), 'utf8');
  const updated = (): boolean => log().includes('after an update of the launcher');
  // The launcher that sends the user to Google has to be the one that they come back to.
  const consents: boolean[] = [];
  const consent = google.consent.bind(google);
  google.consent = (address) => {
    consents.push(updated());
    return consent(address);
  };
  google.revoke();
  rmSync(join(computer.home, 'sign-in.json'));
  await computer.publish([app], await Computer.pack(computer.page, computer.port, { newer: true }));
  const { text } = await computer.run();
  await computer.browser.open(computer.address(text)).catch(() => {});
  for (let count = 0; !updated(); count++) {
    assert.ok(count < 100);
    await wait(100);
  }
  assert.match(await computer.settled(), /Google Drive is connected/);
  assert.deepEqual(consents, [true]);
});
