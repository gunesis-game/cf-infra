import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { hooks } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';

/** Installed apps, configured by the real contract package, in temporary folders. */
export class Fixtures {
  readonly #test: TestContext;
  /** What the app declares. The host must never be used. */
  readonly declaration = { pathUrl: 'https://app.invalid/notes/' };
  readonly app = `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { Mount } from '../config/mount.ts';
import { greet } from './greet.ts';
import { suffix } from '@gunesis-game/lib';
import { sep } from 'path';

export class App implements Bootstrap {
  readonly #mount: Mount;

  constructor(mount: Mount) {
    this.#mount = mount;
  }

  async handle({ request, identity, logger, ...rest }: Context): Promise<Response> {
    if (request.url === new URL('fail', this.#mount.pathUrl).href) throw new Error('secret detail');
    logger.info.enqueue(new Error('from the app'));
    return Response.json({ text: greet(identity.email) + suffix + sep, user: identity.user, rest: Object.keys(rest), headers: [...request.headers.keys()], cookie: request.headers.get('cookie'), body: await request.text(), url: request.url, mount: this.#mount });
  }
}
`;

  /** An app that sends messages, and one that gets them and has folders. */
  readonly sender = {
    'src/app.ts': `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Greetings } from './greetings.ts';

export class App implements Bootstrap {
  constructor(greetings: Greetings) {}
  async handle(): Promise<Response> { return new Response(); }
}
`,
    'src/greetings.ts': `import type { StateProducer } from '../config/state-producer.ts';

export interface Greetings extends StateProducer<'greetings'> {}
`,
  };
  readonly subscriber = {
    'src/app.ts': `import type { HubChannel } from '../config/hub-channel.ts';
import type { Backup } from './backup.ts';
import type { Data } from './data.ts';
import type { Incoming } from './incoming.ts';

export class App implements HubChannel<'greetings'> {
  constructor(incoming: Incoming, data: Data, backup: Backup) {}
  async handle(): Promise<Response> { return new Response(); }
}
`,
    'src/incoming.ts': "import type { StateConsumer } from '../config/state-consumer.ts';\n\nexport interface Incoming extends StateConsumer {}\n",
    'src/data.ts': "import type { Folder } from '../config/folder.ts';\n\nexport interface Data extends Folder {}\n",
    'src/backup.ts': "import type { Folder } from '../config/folder.ts';\n\nexport interface Backup extends Folder {}\n",
  };

  constructor(test: TestContext) {
    this.#test = test;
  }

  /** Writes files below a new folder, which is removed when the test ends. */
  dir(files: Record<string, string>): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cf-infra-test-')));
    this.#test.after(() => rmSync(dir, { recursive: true, force: true }));
    this.write(dir, files);
    return dir;
  }

  write(dir: string, files: Record<string, string | Buffer>): void {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
  }

  /** An installation folder with the app and one dependency. Returns the folder and the app's own folder in it. */
  async installed(source: string = this.app, name = '@gunesis-game/demo', files: Record<string, string | Buffer> = {}): Promise<{ root: string; packageDir: string }> {
    const root = this.dir({
      'node_modules/@gunesis-game/lib/package.json': '{"name":"@gunesis-game/lib","version":"1.0.0","type":"module","exports":{"workerd":"./worker.js","node":"./node.js","default":"./other.cjs"}}',
      'node_modules/@gunesis-game/lib/worker.js': "export { suffix } from './suffix.js';\n",
      'node_modules/@gunesis-game/lib/node.js': "export { suffix } from './suffix.js';\n",
      'node_modules/@gunesis-game/lib/suffix.js': "export const suffix = '!';\n",
      [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', cfInfra: this.declaration }),
      [`node_modules/${name}/src/app.ts`]: source,
      [`node_modules/${name}/src/greet.ts`]: 'export function greet(name: string): string { return `hello ${name}`; }\n',
    });
    const packageDir = join(root, 'node_modules', name);
    this.write(packageDir, files);
    await hooks.updateConfig({ rootProjectManifestDir: packageDir });
    return { root, packageDir };
  }

  manifest(dir: string, change: (manifest: Record<string, any>) => void): void {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    change(manifest);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  }
}
