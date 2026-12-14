import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, relative, isAbsolute, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

const [home, pnpm, archiveFile, expected] = process.argv.slice(2);
if (!isAbsolute(home) || !isAbsolute(pnpm) || !/^[a-f0-9]{64}$/.test(expected)) throw new Error('Invalid bootstrap arguments');
const bytes = await readFile(archiveFile);
if (!bytes.length || bytes.length > 5 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Bootstrap launcher archive integrity mismatch');
const parent = join(home, 'native-launchers');
await mkdir(parent, { recursive: true, mode: 0o700 });
const env = { ...process.env, CF_INFRA_HOME: home, PNPM_HOME: join(home, 'toolchain', 'home') };
const run = promisify(execFile);
const pointer = join(home, 'native-launcher.json');
let selected;
try {
  const saved = JSON.parse(await readFile(pointer, 'utf8'));
  const file = await realpath(saved.entry);
  const path = relative(await realpath(parent), file);
  if (/^[a-f0-9]{64}$/.test(saved.hash) && !isAbsolute(path) && path.startsWith(saved.hash + '-') && path.endsWith(sep + 'launcher' + sep + 'bin.mjs')) selected = file;
} catch {}
if (!selected) {
  const directory = join(parent, expected + '-' + randomUUID());
  await mkdir(directory, { mode: 0o700 });
  try {
    await writeFile(join(directory, 'launcher.tgz'), bytes);
    await writeFile(join(directory, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@12.29.0', dependencies: { '@gunesis-game/cf-infra-launcher': 'file:launcher.tgz' } }));
    await writeFile(join(directory, 'pnpm-workspace.yaml'), 'allowBuilds: {}\nstrictDepBuilds: true\n');
    await run(pnpm, ['install', '--offline', '--prod', '--ignore-scripts', '--ignore-pnpmfile', '--no-frozen-lockfile'], { cwd: directory, env, timeout: 120000, windowsHide: true });
    const root = await realpath(join(directory, 'node_modules', '@gunesis-game', 'cf-infra-launcher'));
    const path = relative(await realpath(directory), root);
    if (!path || isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) throw new Error('Launcher escaped installation directory');
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    if (manifest.name !== '@gunesis-game/cf-infra-launcher' || manifest.dependencies || manifest.optionalDependencies || manifest.peerDependencies || manifest.scripts) throw new Error('Invalid launcher manifest');
    selected = join(root, 'launcher', 'bin.mjs');
    await run(process.execPath, [selected, '--verify-install'], { env, timeout: 15000 });
    // Activation uses the same atomic pointer format as subsequent registry updates.
    const temporary = pointer + '.' + randomUUID();
    await writeFile(temporary, JSON.stringify({ hash: expected, entry: selected }), { mode: 0o600 });
    const { rename } = await import('node:fs/promises');
    try { await rename(temporary, pointer); } finally { await rm(temporary, { force: true }); }
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}
const { spawn } = await import('node:child_process');
const child = spawn(process.execPath, [selected], { env, stdio: 'inherit', windowsHide: true });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
