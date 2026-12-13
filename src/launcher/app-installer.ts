import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HomeFolder } from './home-folder.ts';
import type { InstalledApp } from './installed-app.ts';
import type { ListedApp } from './listed-app.ts';
import type { PackedModules } from './packed-modules.ts';
import type { PageFiles } from './page-files.ts';

/** Downloads and unpacks apps. Every build of an app has a folder of its own, so a running one is never changed. */
export class AppInstaller {
  readonly #home: HomeFolder;
  readonly #files: PageFiles;
  readonly #entryFile = 'entry.txt';
  readonly #storeFile = 'store.txt';

  constructor(home: HomeFolder, files: PageFiles) {
    this.#home = home;
    this.#files = files;
  }

  async install(app: ListedApp): Promise<InstalledApp> {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(app.name)) throw new Error(`"${app.name}" cannot be the name of an app`);
    const name = join('apps', app.name, this.#build(app));
    const folder = this.#home.in(name);
    if (!existsSync(folder)) {
      const { entry, storeEntry, modules }: PackedModules = JSON.parse((await this.#files.file(app.file, app.sha256)).toString());
      if (!Object.hasOwn(modules, entry)) throw new Error(`${app.name} has no entry`);
      if (app.storeTakes && !Object.hasOwn(modules, storeEntry ?? '')) throw new Error(`${app.name} has no store`);
      for (const module of Object.keys(modules)) this.#check(module);
      this.#home.add(name, (unfinished) => {
        const own = { 'package.json': '{"type":"module"}', [this.#entryFile]: entry, ...(storeEntry === undefined ? {} : { [this.#storeFile]: storeEntry }) };
        for (const [module, code] of Object.entries({ ...modules, ...own })) {
          mkdirSync(dirname(join(unfinished, module)), { recursive: true });
          writeFileSync(join(unfinished, module), code);
        }
      });
    }
    const module = (file: string): string => join(folder, readFileSync(join(folder, file), 'utf8'));
    return { ...app, folder, entry: module(this.#entryFile), ...(app.storeTakes ? { storeEntry: module(this.#storeFile) } : {}) };
  }

  /** Removes apps and builds that are not in the list. Only call this while no app runs. */
  clean(apps: ListedApp[]): void {
    this.#home.keepOnly('apps', apps.map(({ name }) => name));
    for (const app of apps) this.#home.keepOnly(join('apps', app.name), [this.#build(app)]);
  }

  #build({ sha256 }: ListedApp): string {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('the list has a hash that is not one');
    return sha256.slice(0, 16);
  }

  /** A name must not lead out of the folder of the app. */
  #check(module: string): void {
    const good = module.startsWith('app/') && module.split('/').every((part) => /^[\w.@-]+$/.test(part) && !/^\.+$/.test(part));
    if (!good) throw new Error(`"${module}" cannot be the name of a module`);
  }
}
