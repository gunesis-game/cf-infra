import { isAbsolute, resolve } from 'node:path';
import { HomeFolder } from './home-folder.ts';
import { LauncherRuntime } from './launcher-runtime.ts';
import { LauncherInstallation } from './launcher-installation.ts';
import { NativeSelection } from './native-selection.ts';
import { PnpmInstaller } from './pnpm-installer.ts';
import { RegistryFiles } from './registry-files.ts';
import { RegistryAppInstaller } from './registry-app-installer.ts';
import { SignIn } from './sign-in.ts';

const directory = process.env.CF_INFRA_HOME;
if (!directory || !isAbsolute(directory)) throw new Error('CF_INFRA_HOME must be an absolute directory');
const home = new HomeFolder(directory);
const settings = { page: 'https://apps.gunesis.net', port: 4100 };
const pnpm = home.in('toolchain', 'pnpm-12.29.0', process.platform === 'win32' ? 'pnpm.exe' : 'pnpm');
if (!process.argv.slice(2).includes('--verify-install')) {
  const runtime = new LauncherRuntime(home, resolve(import.meta.dirname, '..'), 'launcher/run-app.mjs', settings);
  await runtime.run((_files, folders, log) => {
    const signIn = new SignIn('https://packages.gunesis.net', `http://127.0.0.1:${settings.port}/registry-signed-in`, home, 'registry');
    const registry = new RegistryFiles(signIn);
    const installer = new RegistryAppInstaller(registry, new PnpmInstaller(home, pnpm, () => signIn.token()), folders);
    return {
      installer,
      registrySignIn: signIn,
      ready: () => signIn.signedIn(),
      update: async () => {
        const archive = await registry.launcher(new NativeSelection(home).selected()?.hash);
        if (archive) {
          await new LauncherInstallation(home, pnpm).activate(archive);
          log.line('Native launcher update installed for next startup');
        }
        return undefined;
      },
    };
  });
}
