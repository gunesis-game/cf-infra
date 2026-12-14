import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

/** Produces self-contained, pnpm-first bootstrap candidates without publishing them. */
export class NativeBootstrap {
  readonly #source: string;
  constructor(source: string) { this.#source = source; }
  async build(archive: Buffer, version: string): Promise<Record<string, string>> {
    if (!archive.length || archive.length > 5 * 1024 * 1024) throw new Error('Invalid launcher archive size');
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid launcher version');
    const values: Record<string, string> = {
      NATIVE_VERSION: version,
      NATIVE_HASH: createHash('sha256').update(archive).digest('hex'),
      NATIVE_ARCHIVE: archive.toString('base64'),
      NATIVE_START: (await readFile(join(this.#source, 'native-start.mjs'))).toString('base64'),
      TOOLCHAIN_SH: (await readFile(join(this.#source, 'toolchain.sh'))).toString('base64'),
      TOOLCHAIN_PS1: (await readFile(join(this.#source, 'toolchain.ps1'))).toString('base64'),
    };
    for (const name of ['home-folder', 'launcher-installation', 'native-selection']) {
      values[name.replaceAll('-', '_')] = (await readFile(join(this.#source, '../launcher', name + '.ts'))).toString('base64');
    }
    const result: Record<string, string> = {};
    for (const name of ['native-bootstrap.sh', 'native-bootstrap.ps1']) {
      result[name] = (await readFile(join(this.#source, name), 'utf8')).replace(/@@(\w+)@@/g, (_, key: string) => {
        if (!Object.hasOwn(values, key)) throw new Error('Unknown native bootstrap placeholder');
        return values[key];
      });
    }
    return result;
  }
}
