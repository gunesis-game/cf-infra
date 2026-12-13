import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { HomeFolder } from './home-folder.ts';
import type { ListedApp } from './listed-app.ts';

/** The folders that apps ask for. Every app has its own, and they stay when the app or the launcher is removed. */
export class AppFolders {
  readonly #folder: HomeFolder;
  readonly #launcher: HomeFolder;
  readonly #file = 'folders.json';

  /** Takes where the folders are made, and the folder of the launcher. */
  constructor(folder: HomeFolder, launcher: HomeFolder) {
    this.#folder = folder;
    this.#launcher = launcher;
  }

  /** The folders that the user put somewhere else, by `app/name`. */
  placed(): Record<string, string> {
    return JSON.parse(this.#folder.read(this.#file) ?? '{}');
  }

  /** Sets where a folder is, written as `app/name=path`. Moves nothing. */
  place(choice: string): void {
    const [, name, path] = /^([^/=]+\/[^/=]+)=(.+)$/s.exec(choice) ?? [];
    if (name === undefined) throw new Error(`"${choice}" does not say which folder goes where. Write it as app/name=path, with the name that the app uses.`);
    // A shell does not replace this after the name.
    const folder = resolve(path.replace(/^~(?=[\\/]|$)/, () => homedir()));
    // The app could otherwise read the keys of the launcher, or change it.
    const taken = [this.#folder.path, this.#launcher.path].some((own) => this.#contains(own, folder) || this.#contains(folder, own));
    if (taken) throw new Error(`${folder} cannot be used, because the launcher has files of its own there.`);
    this.#folder.write(this.#file, JSON.stringify({ ...this.placed(), [name]: folder }));
  }

  /** The paths of the folders that this app asks for, by their names. The same ones every time, as the contract asks. */
  of({ name: app, wiring }: ListedApp): Record<string, string> {
    const placed = this.placed();
    return Object.fromEntries((wiring.stateStore?.needs ?? []).map(({ name }) => {
      const folder = placed[`${app}/${name}`] ?? this.#folder.in(app, this.#directory(name));
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      return [name, folder];
    }));
  }

  /** Some systems see no difference between `data` and `Data`, and Windows reserves names such as `con`. */
  #directory(name: string): string {
    if (/^[a-z][a-z0-9_]*$/.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(name)) return name;
    return `folder-${createHash('sha256').update(name).digest('hex').slice(0, 16)}`;
  }

  #contains(parent: string, path: string): boolean {
    const way = relative(parent, path);
    return !isAbsolute(way) && way.split(/[\\/]/)[0] !== '..';
  }
}
