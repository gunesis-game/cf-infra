import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

/** Packs only the trusted launcher source, without running package lifecycle scripts. */
export class LauncherArchive {
  readonly #source: string;

  constructor(source: string) { this.#source = source; }

  async pack(): Promise<{ bytes: Buffer; version: string; integrity: string }> {
    const output = await mkdtemp(join(tmpdir(), 'cf-infra-launcher-pack-'));
    try {
      const manifest = JSON.parse(await readFile(join(this.#source, 'package.json'), 'utf8'));
      if (manifest.name !== '@gunesis-game/cf-infra-launcher' || !/^\d+\.\d+\.\d+$/.test(manifest.version) || manifest.private !== true || manifest.scripts || manifest.dependencies || manifest.optionalDependencies || manifest.peerDependencies || manifest.bundleDependencies || manifest.bundledDependencies) throw new Error('Unexpected launcher package manifest');
      const { PATH, Path, SystemRoot, WINDIR, HOME, USERPROFILE, TEMP, TMP, TMPDIR, PNPM_HOME, LOCALAPPDATA, APPDATA } = process.env;
      const pnpm = process.env.npm_execpath;
      if (!pnpm) throw new Error('Run delivery through pnpm');
      const program = /\.(?:c?js|mjs)$/i.test(pnpm) ? process.execPath : pnpm;
      const prefix = program === process.execPath ? [pnpm] : [];
      await promisify(execFile)(program, [...prefix, 'pack', '--ignore-scripts', '--pack-destination', output], {
        cwd: this.#source, env: { PATH, Path, SystemRoot, WINDIR, HOME, USERPROFILE, TEMP, TMP, TMPDIR, PNPM_HOME, LOCALAPPDATA, APPDATA }, timeout: 60_000,
      });
      const names = await readdir(output);
      if (names.length !== 1 || !names[0].endsWith('.tgz')) throw new Error('Expected one launcher archive');
      const file = join(output, names[0]);
      const size = (await stat(file)).size;
      if (!size || size > 5 * 1024 * 1024) throw new Error('Launcher archive exceeds size ceiling');
      const bytes = await readFile(file);
      return { bytes, version: manifest.version, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
    } finally { await rm(output, { recursive: true, force: true }); }
  }
}
