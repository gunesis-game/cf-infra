import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { InstalledApp } from './installed-app.ts';
import type { ProgramPlace } from './watch/program-place.ts';

/** Finds where the programs are that the author of an app named. */
export class AppPrograms {
  of({ folder, folders, package: name, wiring }: InstalledApp): ProgramPlace[] {
    return (wiring.childProcesses?.programs ?? []).map((program) =>
      ({ dir: program.from === 'folder' ? folders[program.name] : this.#package(join(folder, 'node_modules', name), program.name), path: program.path }));
  }

  /** Where Node.js finds a package for the app, which pnpm keeps next to where the app really is. */
  #package(app: string, name: string): string {
    const paths = createRequire(join(realpathSync.native(app), 'package.json')).resolve.paths(name) ?? [];
    const found = paths.map((path) => join(path, name)).find((path) => existsSync(path));
    // A package for another operating system is not installed.
    return found ?? join(app, 'node_modules', name);
  }
}
