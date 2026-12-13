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

  /** An app that needs data kept. */
  readonly statefulApp = `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Greetings } from './greetings.ts';
import type { SavedGreetings } from './saved-greetings.ts';

export class App implements Bootstrap {
  constructor(greetings: Greetings, savedGreetings: SavedGreetings) {}
  async handle(): Promise<Response> { return new Response(); }
}
`;
  readonly statefulInterface = `import type { Stateful } from '../config/stateful.ts';

export interface Greetings extends Stateful<{ text: string }> {}
`;
  readonly hydrationInterface = `import type { Hydration } from '../config/hydration.ts';
import type { Greetings } from './greetings.ts';

export interface SavedGreetings extends Hydration<Greetings> {}
`;

  /** The app that keeps the data of all apps. */
  readonly storeApp = `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Files } from './files.ts';

export class App implements Bootstrap {
  constructor(files: Files) {}
  async handle(): Promise<Response> { return new Response(); }
}
`;
  readonly storeInterface = `import type { Folder } from '../config/folder.ts';
import type { StateStore } from '../config/state-store.ts';

export interface Files extends StateStore<{ data: Folder; backup: Folder }> {}
`;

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

  write(dir: string, files: Record<string, string>): void {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
  }

  /** An installation folder with the app and one dependency. Returns the folder and the app's own folder in it. */
  async installed(source: string = this.app, name = '@gunesis-game/demo', files: Record<string, string> = {}): Promise<{ root: string; packageDir: string }> {
    const root = this.dir({
      'node_modules/@gunesis-game/lib/package.json': '{"name":"@gunesis-game/lib","type":"module","exports":{"workerd":"./worker.js","node":"./node.js","default":"./other.cjs"}}',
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

  /** An installation folder with the app that keeps data. */
  async installedStateful(name?: string): Promise<{ root: string; packageDir: string }> {
    return this.installed(this.statefulApp, name, { 'src/greetings.ts': this.statefulInterface, 'src/saved-greetings.ts': this.hydrationInterface });
  }

  /** An installation folder with the package that keeps the data of all apps. */
  async installedStore(name?: string): Promise<{ root: string; packageDir: string }> {
    return this.installed(this.storeApp, name, { 'src/files.ts': this.storeInterface });
  }

  manifest(dir: string, change: (manifest: Record<string, any>) => void): void {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    change(manifest);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  }
}
