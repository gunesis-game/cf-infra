import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import { LauncherRuntime } from '../../src/launcher/launcher-runtime.ts';
import { PnpmInstaller } from '../../src/launcher/pnpm-installer.ts';
import { RegistryAppInstaller } from '../../src/launcher/registry-app-installer.ts';
import { RegistryFiles } from '../../src/launcher/registry-files.ts';

// Only the registry transport and pnpm subprocess are simulated. App processes use the native entry.
const { directory, page, port, registry } = JSON.parse(process.env.TEST_COMPUTER!);
const home = new HomeFolder(directory);
const runtime = new LauncherRuntime(home, { page, port });
await runtime.run(folders => {
  const files = new RegistryFiles({ registryToken: async () => 'fixture' }, async input => {
    const data = JSON.parse(await readFile(registry, 'utf8'));
    const path = new URL(String(input)).pathname;
    return path === '/catalogue.json' ? Response.json(data.catalogue) : new Response(data.locks[path]);
  });
  const pnpm = new PnpmInstaller(home, process.execPath, async () => 'fixture', async (_, _args, cwd) => {
    const { root, name, version } = JSON.parse(await readFile(join(cwd, 'pnpm-lock.yaml'), 'utf8'));
    await cp(join(root, 'node_modules'), join(cwd, 'node_modules'), { recursive: true });
    const manifest = join(cwd, 'node_modules', name, 'package.json');
    await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')), version }));
  });
  return { installer: new RegistryAppInstaller(files, pnpm, folders), ready: async () => true, update: async () => {} };
});
