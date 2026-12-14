import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';
import { HomeFolder } from './home-folder.ts';
import { LauncherInstallation } from './launcher-installation.ts';
import { NativeSelection } from './native-selection.ts';

const [directory, pnpm, archiveFile, hash, version, mode] = process.argv.slice(2);
if (!isAbsolute(directory) || !isAbsolute(pnpm)) throw new Error('Invalid bootstrap paths');
const home = new HomeFolder(directory);
const selection = new NativeSelection(home);
let selected = selection.entry();
if (mode === '--remove' && !selected) throw new Error('Cannot stop an invalid launcher installation');
if (!selected) {
  const bytes = await readFile(archiveFile);
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  await new LauncherInstallation(home, pnpm).activate({ bytes, hash, version, integrity });
  selected = selection.entry();
  if (!selected) throw new Error('Launcher activation failed');
}
const args = mode === '--remove' ? ['--stop'] : process.env.CF_INFRA_VERIFY_INSTALL === '1' ? ['--verify-install'] : [];
const env = { ...process.env, CF_INFRA_HOME: directory };
const child = spawn(process.execPath, [selected, ...args], { env, stdio: 'inherit', windowsHide: true });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
