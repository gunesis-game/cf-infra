import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Installed apps, configured by the real contract package, in temporary folders. */
export class Fixtures {
  readonly #test: TestContext;
  readonly contractDir = dirname(fileURLToPath(import.meta.resolve('@gunesis-game/pnpm-plugin-cf-infra/package.json')));
  readonly hostDir = join(import.meta.dirname, '../src/host');
  readonly app = `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Identity } from '../config/identity.ts';
import type { KeyValueStore } from '../config/key-value-store.ts';
import type { Logger } from '../config/logger.ts';
import { greet } from './greet.ts';
import { suffix } from '@gunesis-game/lib';
import { sep } from 'path';

export class App implements Bootstrap {
  async handle(identity: Identity, kv: KeyValueStore, logger: Logger, request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/fail') throw new Error('secret detail');
    logger.info.enqueue(new Error('from the app'));
    await kv.put('seen', identity.user);
    return Response.json({ text: greet(identity.email) + suffix + sep, seen: await kv.get('seen'), headers: [...request.headers.keys()], cookie: request.headers.get('cookie'), body: await request.text() });
  }
}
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
  async installed(source: string = this.app, name = '@gunesis-game/demo'): Promise<{ root: string; packageDir: string }> {
    const root = this.dir({
      'node_modules/@gunesis-game/lib/package.json': '{"name":"@gunesis-game/lib","type":"module","exports":{"workerd":"./worker.js","default":"./node.cjs"}}',
      'node_modules/@gunesis-game/lib/worker.js': "export { suffix } from './suffix.js';\n",
      'node_modules/@gunesis-game/lib/suffix.js': "export const suffix = '!';\n",
      [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0' }),
      [`node_modules/${name}/src/app.ts`]: source,
      [`node_modules/${name}/src/greet.ts`]: 'export function greet(name: string): string { return `hello ${name}`; }\n',
    });
    const packageDir = join(root, 'node_modules', name);
    const { hooks } = await import(pathToFileURL(join(this.contractDir, 'pnpmfile.mjs')).href);
    await hooks.updateConfig({ rootProjectManifestDir: packageDir });
    return { root, packageDir };
  }

  manifest(dir: string, change: (manifest: Record<string, any>) => void): void {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    change(manifest);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  }
}
