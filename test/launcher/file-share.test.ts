import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Computer } from './computer.ts';

const own = { headers: { 'sec-fetch-site': 'same-origin' } };

/** An app that does with files what the browser asks for, and that offers one while it stops. */
const sharing = (version: string): Record<string, string> => ({
  'src/data.ts': "import type { Folder } from '../config/folder.ts';\n\nexport interface Data extends Folder {}\n",
  'src/files.ts': "import type { FileShare } from '../config/file-share.ts';\n\nexport interface Files extends FileShare {}\n",
  'src/app.ts': `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { FileShareError } from '../config/file-share-error.ts';
import type { StopContext } from '../config/stop-context.ts';
import type { Data } from './data.ts';
import type { Files } from './files.ts';

export class App implements Bootstrap {
  readonly #data: Data;
  readonly #files: Files;

  constructor(files: Files, data: Data) {
    this.#data = data;
    this.#files = files;
  }

  async handle(context: Context): Promise<Response> {
    const values = new URL(context.request.url).searchParams;
    const [use, offer, path] = [values.get('use'), values.get('offer') ?? '', values.get('path') ?? join(this.#data.path, 'photo.bin')];
    try {
      if (use === 'offer') {
        writeFileSync(path, new Uint8Array(3_000_000).fill(200));
        return new Response(await this.#files.offer(context, path));
      }
      if (use === 'withdraw') await this.#files.withdraw(context, offer);
      if (use === 'fetch') await this.#files.fetch(context, offer, path, Number(values.get('max') ?? 3_000_000));
      if (use === 'lie') await this.#files.offer({ ...context }, path);
      if (use === 'steal') process.send!({ type: 'share', id: 99, share: 'Other', use: 'offer', path });
      return new Response('${version}');
    } catch (error) {
      return new Response(\`\${(error as Error).name} \${(error as FileShareError).reason}: \${(error as Error).message}\`);
    }
  }

  async beforeStop(context: StopContext): Promise<void> {
    const path = join(this.#data.path, 'bye.txt');
    writeFileSync(path, 'bye');
    writeFileSync(join(this.#data.path, 'offer.txt'), await this.#files.offer(context, path));
  }
}
`,
});

test('an app gives a file to another one on the same computer, until it withdraws it or stops', async (t) => {
  const computer = await Computer.start(t);
  // Left from a sudden end.
  mkdirSync(join(computer.home, 'incoming'));
  writeFileSync(join(computer.home, 'incoming', 'part'), 'x');
  const ask = async (name: string, values: Record<string, string>): Promise<string> => (await computer.browser.send(computer.url(`/notes/?${new URLSearchParams(values)}`, name), own)).text;
  const other = await computer.app(undefined, 'other', sharing('other'));
  await computer.publish([await computer.app(undefined, 'demo', sharing('one')), other]);
  await computer.open();
  await computer.enter();
  await computer.enter('other');

  const offer = await ask('demo', { use: 'offer' });
  assert.match(offer, /^[\w.-]{40,}$/);
  assert.equal(await ask('other', { use: 'fetch', offer }), 'other');
  const got = join(computer.home, 'folders/other', readdirSync(join(computer.home, 'folders/other'))[0]);
  assert.deepEqual(readFileSync(join(got, 'photo.bin')), Buffer.alloc(3_000_000, 200));
  assert.deepEqual(readdirSync(join(computer.home, 'incoming')), []);

  assert.equal(await ask('other', { use: 'fetch', offer, max: '2999999' }), 'FileShareError too-large: the file cannot be fetched: too-large');
  assert.match(await ask('other', { use: 'fetch', offer, path: join(computer.home, 'current') }), /^TypeError undefined: .* is not in a folder of the app$/);
  assert.match(await ask('demo', { use: 'lie' }), /^TypeError undefined: pass the same context/);
  await ask('demo', { use: 'withdraw', offer });
  assert.match(await ask('other', { use: 'fetch', offer }), /^FileShareError gone/);

  // The stop context is accepted, and the offers end with the process.
  const last = await ask('demo', { use: 'offer' });
  await computer.publish([await computer.app(undefined, 'demo', sharing('two')), other]);
  await computer.update();
  assert.equal(await ask('demo', {}), 'two');
  assert.match(await ask('other', { use: 'fetch', offer: last }), /^FileShareError gone/);
  const from = join(computer.home, 'folders/demo', readdirSync(join(computer.home, 'folders/demo'))[0]);
  assert.match(await ask('other', { use: 'fetch', offer: readFileSync(join(from, 'offer.txt'), 'utf8') }), /^FileShareError gone/);

  // An app that uses an interface that it did not declare is stopped.
  await ask('demo', { use: 'steal' });
  assert.equal(await ask('demo', {}).then((text) => text === 'two' ? text : ask('demo', {})), 'two');
  assert.match(readFileSync(join(computer.home, 'logs/demo.log'), 'utf8'), /demo sent something wrong: a file share that it did not declare/);
});
