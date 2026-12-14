import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Settings } from './launcher/settings.ts';
import type { PackedLauncher } from './packed-launcher.ts';
import type { Pnpm } from './pnpm.ts';

/** Lets pnpm pack the launcher. Its version comes from what is in it, so it only changes when that does. */
export class LauncherPacker {
  readonly name = '@gunesis-game/cf-infra-launcher';
  readonly #sourceDir: string;
  readonly #pnpm: Pnpm;

  /** Takes the `src` folder of this repository. */
  constructor(sourceDir: string, pnpm: Pnpm) {
    this.#sourceDir = sourceDir;
    this.#pnpm = pnpm;
  }

  async pack(settings: Settings): Promise<PackedLauncher> {
    const folder = mkdtempSync(join(tmpdir(), 'cf-infra-launcher-'));
    try {
      writeFileSync(join(folder, 'settings.json'), JSON.stringify(settings));
      // The launcher has the types of its messages in common with the relay.
      for (const part of ['launcher', 'relay']) cpSync(join(this.#sourceDir, part), join(folder, part), { recursive: true });
      const hash = createHash('sha256');
      for (const name of readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort()) {
        if (/\.\w+$/.test(name)) hash.update(`${name.replaceAll('\\', '/')}\n`).update(readFileSync(join(folder, name)));
      }
      // The letter is there because a version may not have a number that starts with 0.
      const version = `0.0.0-v${hash.digest('hex').slice(0, 16)}`;
      writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: this.name, version, type: 'module' }));
      await this.#pnpm.run(folder, 'pack', '--out', 'launcher.tgz');
      return { name: this.name, version, content: readFileSync(join(folder, 'launcher.tgz')) };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}
