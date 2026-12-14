import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile, fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { LauncherArchive } from '../../src/launcher-archive.ts';

test('native pnpm packs and installs the actual trusted launcher', { timeout: 120_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'cf-infra-native-'));
  try {
    const archive = await new LauncherArchive(join(import.meta.dirname, '../../src/launcher')).pack();
    assert.equal(archive.integrity, 'sha512-' + createHash('sha512').update(archive.bytes).digest('base64'));
    const project = join(root, 'project');
    const home = join(root, 'home');
    await mkdir(project);
    await mkdir(home);
    await writeFile(join(project, 'launcher.tgz'), archive.bytes);
    await writeFile(join(project, 'package.json'), JSON.stringify({ private: true, dependencies: { '@gunesis-game/cf-infra-launcher': 'file:launcher.tgz' } }));
    const pnpm = process.env.npm_execpath;
    assert.ok(pnpm, 'Run tests through pnpm');
    const program = /\.(?:c?js|mjs)$/i.test(pnpm) ? process.execPath : pnpm;
    const prefix = program === process.execPath ? [pnpm] : [];
    const { PATH, Path, SystemRoot, WINDIR, HOME, USERPROFILE, TEMP, TMP, TMPDIR, PNPM_HOME, LOCALAPPDATA, APPDATA } = process.env;
    const env = { PATH, Path, SystemRoot, WINDIR, HOME, USERPROFILE, TEMP, TMP, TMPDIR, PNPM_HOME, LOCALAPPDATA, APPDATA, CI: 'true' };
    await promisify(execFile)(program, [...prefix, 'install', '--offline', '--ignore-scripts', '--ignore-pnpmfile', '--prod', '--no-frozen-lockfile'], { cwd: project, env, timeout: 60_000 });
    const installed = join(project, 'node_modules', '@gunesis-game', 'cf-infra-launcher');
    const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
    assert.equal(manifest.version, archive.version);
    await promisify(execFile)(process.execPath, [join(installed, 'launcher', 'bin.mjs'), '--stop'], { cwd: project, env: { ...env, CF_INFRA_HOME: home }, timeout: 15_000 });
    const code = await realpath(installed);
    for (const name of ['legacy-main.ts', 'app-installer.ts', 'node-installer.ts', 'packed-modules.ts']) {
      await assert.rejects(readFile(join(code, 'launcher', name)), { code: 'ENOENT' });
    }
    const folder = join(root, 'app');
    const entry = join(folder, 'node_modules', 'demo', 'index.ts');
    await mkdir(join(folder, 'node_modules', 'demo'), { recursive: true });
    await writeFile(join(folder, 'node_modules', 'demo', 'package.json'), '{"type":"module"}');
    await writeFile(entry, `
      import { readFileSync } from 'node:fs';
      import assert from 'node:assert/strict';
      assert.equal(process.env.CF_INFRA_REGISTRY_TOKEN, undefined);
      assert.throws(() => readFileSync(${JSON.stringify(join(project, 'launcher.tgz'))}), { code: 'ERR_ACCESS_DENIED' });
      export class Demo { value: number = 42; }
    `);
    const child = fork(join(code, 'launcher', 'run-app.mjs'), {
      cwd: folder, env: {}, windowsHide: true,
      execArgv: ['--permission', '--allow-fs-read=' + code, '--allow-fs-read=' + folder, '--disable-sigusr1'],
    });
    const exit = once(child, 'exit');
    try {
      const ready = once(child, 'message', { signal: AbortSignal.timeout(15_000) });
      child.send({ type: 'start', app: { entry, wiring: { takes: [] } } });
      assert.deepEqual((await Promise.race([ready, exit]))[0], { type: 'ready' });
    } finally {
      child.kill();
      await exit;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
