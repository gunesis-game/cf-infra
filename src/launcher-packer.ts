import { join } from 'node:path';
import type { Settings } from './launcher/settings.ts';
import { ModuleCollector } from './module-collector.ts';

/** Puts the launcher into one file that Node.js can run. The file unpacks its modules next to itself when it starts. */
export class LauncherPacker {
  readonly #sourceDir: string;

  /** Takes the `src` folder of this repository. */
  constructor(sourceDir: string) {
    this.#sourceDir = sourceDir;
  }

  pack(settings: Settings): string {
    const modules = new Map<string, string>();
    const collector = new ModuleCollector(modules, this.#sourceDir, 'code');
    const main = collector.add(join(this.#sourceDir, 'launcher/main.ts'));
    const host = collector.add(join(this.#sourceDir, 'launcher/app/app-host.ts'));
    const mount = collector.add(join(this.#sourceDir, 'launcher/app/deployed-mount.ts'));
    const requests = collector.add(join(this.#sourceDir, 'launcher/app/state-requests.ts'));
    const state = collector.add(join(this.#sourceDir, 'launcher/app/relayed-state.ts'));
    // The start of the process of an app, or of the store. Written here because the collector refuses import(), which only this needs.
    modules.set('run-app.js', [
      `import { AppHost } from './${host}';`,
      `import { DeployedMount } from './${mount}';`,
      `import { RelayedState } from './${state}';`,
      `import { StateRequests } from './${requests}';`,
      'const [entry, pathUrl, takes, folders] = process.argv.slice(2);',
      'const send = process.send.bind(process);',
      "process.on('disconnect', () => process.exit());",
      '// A promise that the app forgot must not stop the requests of others.',
      "process.on('unhandledRejection', (error) => console.error(error));",
      '// The contract guarantees that the Bootstrap class or the StateStore class is the only export, whatever its name is.',
      'const [App] = Object.values(await import(entry));',
      'const mount = new DeployedMount(pathUrl);',
      'const requests = new StateRequests(send);',
      '// Everything else that a constructor takes is an interface that extends Stateful.',
      'const give = (name) => {',
      "  if (name === 'Mount') return mount;",
      "  if (name === 'StateFolders') return Object.freeze(JSON.parse(folders));",
      '  return new RelayedState(name, requests);',
      '};',
      "const host = new AppHost(() => new App(...takes.split(',').filter(Boolean).map(give)), send);",
      "process.on('message', (message) => void (message.type === 'told' ? requests : host).receive(message));",
      "send({ type: 'ready' });",
      '',
    ].join('\n'));
    modules.set('package.json', '{"type":"module"}');
    modules.set('settings.json', JSON.stringify(settings));
    return [
      "import { createHash } from 'node:crypto';",
      "import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';",
      "import { dirname, join } from 'node:path';",
      "import { pathToFileURL } from 'node:url';",
      `const modules = ${JSON.stringify(Object.fromEntries(modules))};`,
      "const id = createHash('sha256').update(JSON.stringify(modules)).digest('hex').slice(0, 16);",
      "const parent = join(import.meta.dirname, 'launcher');",
      'const folder = join(parent, id);',
      'if (!existsSync(folder)) {',
      '  mkdirSync(parent, { recursive: true });',
      "  const unfinished = mkdtempSync(join(parent, 'unfinished-'));",
      '  for (const [name, code] of Object.entries(modules)) {',
      '    mkdirSync(dirname(join(unfinished, name)), { recursive: true });',
      '    writeFileSync(join(unfinished, name), code);',
      '  }',
      '  try {',
      '    renameSync(unfinished, folder);',
      '  } catch (error) {',
      '    rmSync(unfinished, { recursive: true, force: true });',
      '    // Another start can have been first.',
      '    if (!existsSync(folder)) throw error;',
      '  }',
      '}',
      `await import(pathToFileURL(join(folder, ${JSON.stringify(main)})).href);`,
      '',
    ].join('\n');
  }
}
