import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Computer } from './computer.ts';

const own = { headers: { 'sec-fetch-site': 'same-origin' } };

/** An app that keeps a note in the files of the user, and, with `beforeStop`, says goodbye there before it stops. */
const journal = (version: string, stops: boolean): Record<string, string> => ({
  'src/journal.ts': "import type { UserFiles } from '../config/user-files.ts';\n\nexport interface Journal extends UserFiles {}\n",
  'src/app.ts': `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { StopContext } from '../config/stop-context.ts';
import type { Journal } from './journal.ts';

export class App implements Bootstrap {
  readonly #journal: Journal;
  #stop: StopContext | undefined;
  #hang = false;

  constructor(journal: Journal) {
    this.#journal = journal;
  }

  async handle(context: Context): Promise<Response> {
    const url = new URL(context.request.url);
    if (url.searchParams.has('hang')) this.#hang = true;
    if (url.searchParams.has('slow')) {
      // Still running when the stop is over, and then tries the context of that stop.
      while (this.#stop === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        await this.#journal.write(this.#stop!, 'late.md', 'late');
        return new Response('kept');
      } catch (error) {
        return new Response((error as Error).message);
      }
    }
    return new Response('${version}');
  }
${stops ? `
  async beforeStop(context: StopContext): Promise<void> {
    this.#stop = context;
    await this.#journal.write(context, 'bye.md', \`${version} \${context.identity.email} \${context.gracePeriod}\`);
    if (this.#hang) await new Promise(() => {});
  }` : ''}
}
`,
});

test('an app finishes its work in beforeStop before a planned stop, within the grace period', async (t) => {
  const computer = await Computer.start(t);
  const { google } = computer.page.relay;
  const send = async (query = ''): Promise<string> => (await computer.browser.send(computer.url(`/notes/${query}`), own)).text;
  const replace = async (version: string, stops: boolean): Promise<void> => {
    await computer.publish([await computer.app(undefined, 'demo', journal(version, stops))]);
    await computer.update();
  };
  await computer.publish([await computer.app(undefined, 'demo', journal('one', true))]);
  await computer.open();
  await computer.enter();
  assert.equal(await send(), 'one');

  // Replaced by a new version: the write in beforeStop is kept, as the user signed in here.
  const slow = send('?slow');
  await replace('two', false);
  assert.equal(await send(), 'two');
  assert.equal(google.files.text('bye.md'), 'one ann@example.test 3000');
  // The request that was running could finish, but the context of the stop was refused once beforeStop had settled.
  assert.equal(await slow, 'the stop that this context belongs to is over: beforeStop() settled, or the grace period ended');
  assert.equal(google.files.text('late.md'), undefined);

  // An app without beforeStop is replaced as before.
  await replace('three', true);
  assert.equal(await send(), 'three');
  assert.equal(google.files.text('bye.md'), 'one ann@example.test 3000');

  // One that does not finish is stopped when the grace period is over, and the new version waits for that.
  assert.equal(await send('?hang'), 'three');
  await replace('four', false);
  assert.equal(await send(), 'four');
  assert.equal(google.files.text('bye.md'), 'three ann@example.test 3000');
  assert.match(readFileSync(join(computer.home, 'logs/demo.log'), 'utf8'), /demo is stopped, because it did not finish within the grace period of 3000 ms/);
});

test('an app gets beforeStop when the launcher stops', async (t) => {
  const computer = await Computer.start(t);
  const { google } = computer.page.relay;
  await computer.publish([await computer.app(undefined, 'demo', journal('one', true))]);
  await computer.open();
  await computer.enter();
  assert.equal((await computer.browser.send(computer.url('/notes/'), own)).text, 'one');
  await computer.stop();
  assert.equal(google.files.text('bye.md'), 'one ann@example.test 3000');
});
