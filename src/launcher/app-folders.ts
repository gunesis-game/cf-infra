import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { HomeFolder } from './home-folder.ts';
import type { ListedApp } from './listed-app.ts';

/**
 * The folders that the interface of an app declares. The contract asks for a path of each that exists, stays the same
 * and is only for that app. What happens in them is up to the app, so nothing else here looks at or deletes them.
 */
export class AppFolders {
  readonly #home: HomeFolder;

  constructor(home: HomeFolder) {
    this.#home = home;
  }

  /** The paths, by the names that the author chose. */
  of({ name: app, wiring }: ListedApp): Record<string, string> {
    return Object.fromEntries((wiring.folders ?? []).map((name) => {
      const folder = this.#home.in('folders', app, this.#directory(name));
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      return [name, folder];
    }));
  }

  /** Some systems see no difference between `data` and `Data`, and Windows reserves names such as `con`. */
  #directory(name: string): string {
    if (/^[a-z][a-z0-9_]*$/.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(name)) return name;
    return `folder-${createHash('sha256').update(name).digest('hex').slice(0, 16)}`;
  }
}
