import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';

/** Reads the files of the page that do not depend on any app. */
export class PageSources {
  readonly #sourceDir: string;

  /** Takes the `src` folder of this repository. */
  constructor(sourceDir: string) {
    this.#sourceDir = sourceDir;
  }

  /** The content of each file, by its name on the page. */
  read(): Record<string, string> {
    return {
      'index.html': this.#text('page/index.html'),
      'page.css': this.#text('page/page.css'),
      'page.js': stripTypeScriptTypes(this.#text('page/page.ts')),
      'bootstrap.ps1': this.#text('bootstrap/bootstrap.ps1'),
      'bootstrap.sh': this.#text('bootstrap/bootstrap.sh'),
    };
  }

  #text(name: string): string {
    return readFileSync(join(this.#sourceDir, name), 'utf8').replaceAll('\r\n', '\n');
  }
}
