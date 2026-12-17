import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Computer } from './computer.ts';

const own = { headers: { 'sec-fetch-site': 'same-origin' } };

/** An app that saves what the browser sends to it as a file in Google Drive. */
const saver = {
  'src/drive.ts': "import type { StateProducer } from '../config/state-producer.ts';\n\nexport interface Drive extends StateProducer<'drive'> {}\n",
  'src/app.ts': `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { Mount } from '../config/mount.ts';
import type { Drive } from './drive.ts';

export class App implements Bootstrap {
  readonly #drive: Drive;

  constructor(drive: Drive, mount: Mount) {
    this.#drive = drive;
  }

  async handle(context: Context): Promise<Response> {
    const line = JSON.stringify({ method: 'POST', path: '/upload/drive/v3/files', query: { uploadType: 'media' }, type: 'text/plain' });
    const state = new TextEncoder().encode(line + '\\n' + await context.request.text());
    return await this.#drive.produce(context, state) ?? new Response('nobody', { status: 404 });
  }
}
`,
};

test('connects Google Drive right after the sign-in, and an app saves a file in it', async (t) => {
  const computer = await Computer.start(t);
  const { google } = computer.page.relay;
  await computer.publish([await computer.app(undefined, 'demo', saver)]);
  const page = await computer.open();
  assert.match(page, /Google Drive is connected/);
  // This computer only has the sealed copy, not Google's tokens.
  const kept = readFileSync(join(computer.home, 'drive.json'), 'utf8');
  assert.doesNotMatch(kept, /g-refresh|g-access/);

  await computer.enter();
  const saved = await computer.browser.send(computer.url('/notes/'), { method: 'POST', body: 'tea', ...own });
  assert.deepEqual([saved.status, saved.text], [200, '{"id":"f1"}']);
  assert.deepEqual(google.requests.map(({ body }) => body), ['tea']);

  // A new connection brings the sealed copy, so Drive goes on without the user.
  computer.page.dropConnections();
  google.expire();
  // The launcher waits a second before it connects again.
  await wait(1100);
  const again = await computer.browser.send(computer.url('/notes/'), { method: 'POST', body: 'cake', ...own });
  assert.deepEqual([again.status, again.text], [200, '{"id":"f1"}']);
  assert.equal(google.renewals, 1);
});

test('the apps work when the user says no to Drive, and Drive can be connected later', async (t) => {
  const computer = await Computer.start(t);
  const { google } = computer.page.relay;
  await computer.publish([await computer.app(undefined, 'demo', saver)]);
  google.refuse = true;
  const page = await computer.open();
  assert.match(page, /Google Drive is not connected/);
  assert.ok(!existsSync(join(computer.home, 'drive.json')));
  await computer.enter();
  assert.equal((await computer.browser.send(computer.url('/notes/'), { method: 'POST', body: 'tea', ...own })).status, 401);

  // A link from another website cannot finish it.
  assert.equal((await computer.browser.open(computer.local('/drive-connected?code=g-code-1&state=made-up'))).status, 502);
  google.refuse = false;
  const later = await computer.browser.open(computer.local('/drive'));
  assert.match(later.text, /Google Drive is connected/);
  assert.equal((await computer.browser.send(computer.url('/notes/'), { method: 'POST', body: 'tea', ...own })).status, 200);
});
