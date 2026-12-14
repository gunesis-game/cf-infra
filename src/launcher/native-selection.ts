import { lstatSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { HomeFolder } from './home-folder.ts';

/** Only selects a completed native launcher inside the private installation directory. */
export class NativeSelection {
  readonly #home: HomeFolder;
  constructor(home: HomeFolder) { this.#home = home; }
  entry(): string | undefined { return this.selected()?.entry; }

  selected(): { hash: string; entry: string } | undefined {
    try {
      const pointer = lstatSync(this.#home.in('native-launcher.json'));
      if (!pointer.isFile() || pointer.size > 16 * 1024) return;
      const saved = this.#home.read('native-launcher.json');
      if (!saved) return;
      const { hash, entry } = JSON.parse(saved);
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || typeof entry !== 'string' || !isAbsolute(entry)) return;
      if (!lstatSync(this.#home.in('native-launchers')).isDirectory()) return;
      // Match fs.promises.realpath used by installation, including Windows 8.3 aliases.
      const root = realpathSync.native(this.#home.in('native-launchers'));
      const file = realpathSync.native(entry);
      const path = relative(root, file);
      if (isAbsolute(path) || !path.startsWith(hash + '-') || !path.endsWith(sep + 'launcher' + sep + 'bin.mjs') || !statSync(file).isFile()) return;
      return { hash, entry: file };
    } catch { return; }
  }
}
