import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';

/** Packs only the trusted launcher source, without running package lifecycle scripts. */
export class LauncherArchive {
  readonly #source: string;

  constructor(source: string) { this.#source = source; }

  async pack(): Promise<{ bytes: Buffer; version: string; integrity: string }> {
    const temporary = await mkdtemp(join(tmpdir(), 'cf-infra-launcher-pack-'));
    const output = join(temporary, 'output');
    const project = join(temporary, 'package');
    try {
      const manifest = JSON.parse(await readFile(join(this.#source, 'package.json'), 'utf8'));
      if (manifest.name !== '@gunesis-game/cf-infra-launcher' || !/^\d+\.\d+\.\d+$/.test(manifest.version) || manifest.private !== true || manifest.scripts || manifest.dependencies || manifest.optionalDependencies || manifest.peerDependencies || manifest.bundleDependencies || manifest.bundledDependencies) throw new Error('Unexpected launcher package manifest');
      const { PATH, Path, SystemRoot, WINDIR, HOME, USERPROFILE, TEMP, TMP, TMPDIR, PNPM_HOME, LOCALAPPDATA, APPDATA } = process.env;
      await mkdir(output);
      await mkdir(project);
      const legacy = new Set(['legacy-main.ts', 'app-installer.ts', 'node-installer.ts', 'packed-modules.ts']);
      await cp(this.#source, join(project, 'launcher'), { recursive: true, filter: path => !legacy.has(basename(path)) });
      await cp(join(dirname(this.#source), 'relay'), join(project, 'relay'), { recursive: true });
      for (const name of await readdir(project, { recursive: true })) {
        if (!/\.(?:ts|mjs)$/.test(name)) continue;
        const path = join(project, name);
        if ((await stat(path)).isFile()) await writeFile(path, (await readFile(path, 'utf8')).replaceAll('\r\n', '\n'));
      }
      await writeFile(join(project, 'package.json'), JSON.stringify({ ...manifest, packageManager: undefined, engines: { ...manifest.engines, pnpm: '12.29.0' }, files: ['launcher/**/*.ts', 'launcher/**/*.mjs', 'relay/**/*.ts'], bin: { 'cf-infra-launcher': 'launcher/bin.mjs' } }));
      const pnpm = process.env.npm_execpath;
      if (!pnpm) throw new Error('Run delivery through pnpm');
      const program = /\.(?:c?js|mjs)$/i.test(pnpm) ? process.execPath : pnpm;
      const prefix = program === process.execPath ? [pnpm] : [];
      await promisify(execFile)(program, [...prefix, 'pack', '--offline', '--ignore-scripts', '--pack-destination', output], {
        cwd: project, env: { PATH, Path, SystemRoot, WINDIR, HOME, USERPROFILE, TEMP, TMP, TMPDIR, PNPM_HOME, LOCALAPPDATA, APPDATA }, timeout: 60_000,
      });
      const names = await readdir(output);
      if (names.length !== 1 || !names[0].endsWith('.tgz')) throw new Error('Expected one launcher archive');
      const file = join(output, names[0]);
      const size = (await stat(file)).size;
      if (!size || size > 5 * 1024 * 1024) throw new Error('Launcher archive exceeds size ceiling');
      const bytes = await readFile(file);
      return { bytes, version: manifest.version, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
}
