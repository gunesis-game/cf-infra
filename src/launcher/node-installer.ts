import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HomeFolder } from './home-folder.ts';
import type { NodeRelease } from './node-release.ts';

/** Installs releases of Node.js next to each other in the launcher's folder. The bootstrap scripts install the first one. */
export class NodeInstaller {
  readonly #home: HomeFolder;
  readonly #origin: string;

  constructor(home: HomeFolder, origin = 'https://nodejs.org') {
    this.#home = home;
    this.#origin = origin;
  }

  /** Makes sure that the release is there and is used from the next start. Returns the path of the program. */
  async install({ version, sha256 }: NodeRelease): Promise<string> {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" is not a version of Node.js`);
    const windows = process.platform === 'win32';
    const program = windows ? 'node.exe' : 'node';
    const name = join('node', version);
    if (!existsSync(this.#home.in(name, program))) {
      const system = `${windows ? 'win' : process.platform}-${process.arch}`;
      const expected = sha256[system];
      if (expected === undefined) throw new Error(`there is no Node.js for ${system} in the list`);
      const archive = `node-v${version}-${system}`;
      const content = await this.#download(`/dist/v${version}/${windows ? `${system}/node.exe` : `${archive}.tar.gz`}`, expected);
      this.#home.remove(name);
      this.#home.add(name, (unfinished) => {
        mkdirSync(unfinished);
        if (windows) return writeFileSync(join(unfinished, program), content);
        execFileSync('tar', ['-xzf', '-', '-C', unfinished, `${archive}/bin/node`], { input: content });
        renameSync(join(unfinished, archive, 'bin/node'), join(unfinished, program));
        chmodSync(join(unfinished, program), 0o755);
      });
    }
    this.#home.write(join('node', 'current'), version);
    return this.#home.in(name, program);
  }

  /** Removes other releases. */
  clean({ version }: NodeRelease): void {
    this.#home.keepOnly('node', ['current', version]);
  }

  async #download(path: string, sha256: string): Promise<Buffer> {
    const response = await fetch(new URL(path, this.#origin), { signal: AbortSignal.timeout(15 * 60 * 1000) });
    if (!response.ok) throw new Error(`the download of Node.js answered ${response.status}`);
    const content = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(content).digest('hex') !== sha256) throw new Error('the download of Node.js is damaged');
    return content;
  }
}
