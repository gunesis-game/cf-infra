import { readdirSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

/** Finds the packages that an app consists of: its own, and everything that it depends on. */
export class AppPackages {
  /** Takes the folder of the project, and the name of the package. Returns the real folders. pnpm gives each version one of its own. */
  of(project: string, name: string): string[] {
    const found = new Set<string>();
    const waiting = [realpathSync.native(join(project, 'node_modules', name))];
    for (const folder of waiting) {
      if (found.has(folder)) continue;
      found.add(folder);
      // pnpm puts the dependencies of a package next to it, as links.
      const modules = folder.slice(0, folder.lastIndexOf(`${sep}node_modules${sep}`) + `${sep}node_modules`.length);
      waiting.push(...this.#names(modules).map((name) => realpathSync.native(join(modules, name))));
    }
    return [...found].sort();
  }

  #names(modules: string): string[] {
    return readdirSync(modules).flatMap((name) => name.startsWith('@') ? readdirSync(join(modules, name)).map((rest) => join(name, rest)) : [name]);
  }
}
