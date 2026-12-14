import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { AppInstaller } from './app-installer.ts';
import { NodeInstaller } from './node-installer.ts';
import { HomeFolder } from './home-folder.ts';
import { LauncherRuntime } from './launcher-runtime.ts';
import type { Settings } from './settings.ts';

const file = resolve(process.argv[1]);
const home = new HomeFolder(dirname(file));
const code = resolve(import.meta.dirname, '../..');
const settings: Settings = JSON.parse(readFileSync(join(code, 'settings.json'), 'utf8'));
const nodeInstaller = new NodeInstaller(home);
await new LauncherRuntime(home, code, 'run-app.js', settings).run((files, folders, log, end, keys) => ({
  installer: new AppInstaller(home, files, folders),
  ready: async () => true,
  started: () => home.keepOnly('launcher', [basename(code)]),
  cleanRuntime: node => nodeInstaller.clean(node),
  restart: process.argv.slice(2).includes('--restarted') ? undefined : program => {
    end();
    spawn(program, ['--disable-sigusr1', file, '--background', '--restarted'], {
      detached: true,
      // Other users of the computer can see the options of a program, but not its environment.
      env: { ...process.env, CF_INFRA_BROWSER_KEYS: keys.handOver() },
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
    process.exit();
  },
  update: async ({ node, launcher }) => {
    const current = createHash('sha256').update(readFileSync(home.in('launcher.mjs'))).digest('hex') === launcher.sha256;
    const program = await nodeInstaller.install(node);
    if (current && process.versions.node === node.version) return undefined;
    if (!current) {
      home.write('launcher.mjs', await files.file(launcher.file, launcher.sha256));
      log.line(`the launcher is updated to ${launcher.file}`);
    }
    return program;
  },
}));
