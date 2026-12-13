import { createHash } from 'node:crypto';
import type { AppList } from './launcher/app-list.ts';
import type { NodeRelease } from './launcher/node-release.ts';
import type { PackedApp } from './packed-app.ts';

/** Makes the static files of the page. */
export class SiteBuilder {
  readonly #launcher: string;
  readonly #node: NodeRelease;
  readonly #sources: Readonly<Record<string, string>>;

  /** Takes the packed launcher, the release of Node.js for it, and the other files by name. */
  constructor(launcher: string, node: NodeRelease, sources: Readonly<Record<string, string>>) {
    this.#launcher = launcher;
    this.#node = node;
    this.#sources = sources;
  }

  /** Returns the content of each file, by its path on the page. */
  build(apps: PackedApp[]): Map<string, string> {
    const sha256 = createHash('sha256').update(this.#launcher).digest('hex');
    const file = `/launcher-${sha256.slice(0, 16)}.mjs`;
    const list: AppList = { node: this.#node, launcher: { file, sha256 }, apps: apps.map(({ listed }) => listed) };
    return new Map([
      ['/apps.json', JSON.stringify(list)],
      [file, this.#launcher],
      ...Object.entries(this.#sources).map(([name, source]): [string, string] => [`/${name}`, this.#fill(source)]),
      ...apps.map(({ listed, content }): [string, string] => [listed.file, content]),
    ]);
  }

  #fill(source: string): string {
    const values: Record<string, string> = {
      NODE_VERSION: this.#node.version,
      LAUNCHER: Buffer.from(this.#launcher).toString('base64'),
    };
    for (const [system, sha256] of Object.entries(this.#node.sha256)) values[`SHA256_${system.replace('-', '_').toUpperCase()}`] = sha256;
    return source.replace(/@@(\w+)@@/g, (_match, name: string) => {
      if (values[name] === undefined) throw new Error(`a file of the page needs ${name}, which has no value`);
      return values[name];
    });
  }
}
