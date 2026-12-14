/** Entry point of the launcher. It only creates the classes and connects them. */
import { spawn } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { AppFolders } from './app-folders.ts';
import { AppInstaller } from './app-installer.ts';
import { AppProcess } from './app-process.ts';
import { AppRunner } from './app-runner.ts';
import { Browser } from './browser.ts';
import { BrowserKeys } from './browser-keys.ts';
import { ComputerKey } from './computer-key.ts';
import { HomeFolder } from './home-folder.ts';
import { Launcher } from './launcher.ts';
import { LauncherInstallation } from './launcher-installation.ts';
import { NativeSelection } from './native-selection.ts';
import { LauncherCommands } from './launcher-commands.ts';
import { LocalServer } from './local-server.ts';
import { LogFile } from './log-file.ts';
import { NodeInstaller } from './node-installer.ts';
import { PnpmInstaller } from './pnpm-installer.ts';
import { RegistryFiles } from './registry-files.ts';
import { RegistryAppInstaller } from './registry-app-installer.ts';
import { PageFiles } from './page-files.ts';
import { RelayConnection } from './relay-connection.ts';
import { RelayLinks } from './relay-links.ts';
import { RelayReceiver } from './relay-receiver.ts';
import type { Settings } from './settings.ts';
import { SignIn } from './sign-in.ts';
import { StartPage } from './start-page.ts';
import { Starter } from './starter.ts';

const file = resolve(process.argv[1]);
const options = process.argv.slice(2);
const packaged = realpathSync(file) === resolve(import.meta.dirname, 'bin.mjs');
const optionsHome = process.env.CF_INFRA_HOME;
if (packaged && (!optionsHome || !isAbsolute(optionsHome))) throw new Error('CF_INFRA_HOME must be an absolute directory for the packaged launcher');
const home = new HomeFolder(packaged ? optionsHome! : dirname(file));
const commands = new LauncherCommands(home);
const pnpmProgram = home.in('toolchain', 'pnpm-12.29.0', process.platform === 'win32' ? 'pnpm.exe' : 'pnpm');

if (packaged && options.includes('--verify-install')) {
  // All static imports must have resolved before this point. No network or app execution.
} else if (options.includes('--stop')) {
  await commands.send('stop');
} else if (!options.includes('--background')) {
  const selected = new NativeSelection(home).entry();
  if (selected) process.env.CF_INFRA_HOME = home.path;
  const { text, failed } = await new Starter(selected ?? file).start();
  console.log(text);
  process.exitCode = failed ? 1 : 0;
} else {
  // The packed launcher has its modules in one folder, with this file at code/launcher/.
  const codeDir = packaged ? resolve(import.meta.dirname, '..') : resolve(import.meta.dirname, '../..');
  const { page, port, registry }: Settings = packaged ? { page: 'https://apps.gunesis.net', port: 4100, registry: true } : JSON.parse(readFileSync(join(codeDir, 'settings.json'), 'utf8'));
  const log = new LogFile(home.in('logs', 'launcher.log'));
  const tell = (text: string, failed = false): Promise<void> => {
    log.line(text.replace(/key=\S+/, 'key=…'));
    return new Promise((done) => process.connected ? process.send!({ text, failed }, () => done()) : done());
  };
  const started = (address: string): string => `The apps are running. If your browser does not open, open this address, which works once:\n${address}`;
  const open = (address: string): void => {
    if (!process.env.CF_INFRA_NO_BROWSER) new Browser().open(address);
  };
  const end = (): void => {
    server.close();
    commands.close();
  };

  const signIn = new SignIn(page, `http://127.0.0.1:${port}/signed-in`, home);
  // From a launcher that restarted itself. Not for the programs that this one starts.
  const before = process.env.CF_INFRA_BROWSER_KEYS;
  delete process.env.CF_INFRA_BROWSER_KEYS;
  const keys = new BrowserKeys(before);
  const registrySignIn = registry === true ? new SignIn('https://packages.gunesis.net', `http://127.0.0.1:${port}/registry-signed-in`, home, 'registry') : undefined;
  const server = new LocalServer(port, keys, signIn, new StartPage(), log, registrySignIn);
  const files = new PageFiles(page, signIn);
  const key = new ComputerKey(home);
  const connection = new RelayConnection(new RelayLinks(page, signIn), (nonce) => key.prove(nonce), (question, body) => receiver.answer(question, body), log);
  const runner = new AppRunner((app, after) => new AppProcess(app, codeDir, join(codeDir, packaged ? 'launcher/run-app.mjs' : 'run-app.js'), new LogFile(home.in('logs', `${app.name}.log`)), connection, after));
  const receiver = new RelayReceiver(connection, runner, files);
  const folders = new AppFolders(home);
  const apps = registrySignIn === undefined ? new AppInstaller(home, files, folders) : new RegistryAppInstaller(
    new RegistryFiles(registrySignIn),
    new PnpmInstaller(home, pnpmProgram, () => registrySignIn.token()),
    folders,
  );
  const launcher = new Launcher(
    home,
    signIn,
    files,
    apps,
    packaged ? undefined : new NodeInstaller(home),
    runner,
    receiver,
    key,
    packaged || options.includes('--restarted') ? undefined : (program) => {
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
    () => {
      runner.stop();
      connection.close();
      end();
      process.exit();
    },
    log,
    packaged && registrySignIn ? async () => {
      if (!await registrySignIn.signedIn()) return;
      const current = /[a-f0-9]{64}(?=-[a-f0-9-]+[\\/])/.exec(new NativeSelection(home).entry() ?? file)?.[0];
      const archive = await new RegistryFiles(registrySignIn).launcher(current);
      if (!archive) return;
      const entry = await new LauncherInstallation(home, pnpmProgram).install(archive);
      home.write('native-launcher.json', JSON.stringify({ hash: archive.hash, entry }));
      log.line('Native launcher update installed for next startup');
    } : undefined,
  );

  const command = (name: string): string => {
    if (name === 'stop') setImmediate(() => launcher.stop());
    if (name !== 'open') return '';
    const address = server.entry();
    open(address);
    return address;
  };
  try {
    // Only one program can have the port, so only one launcher runs.
    await server.listen(launcher);
    await commands.receive(command);
    if (!packaged) home.keepOnly('launcher', [basename(codeDir)]);
    launcher.update();
    setInterval(() => launcher.update(), 24 * 60 * 60 * 1000);
    if (before === undefined) {
      const address = server.entry();
      open(address);
      await tell(started(address));
    } else {
      // The browser has a tab already, which goes on with this launcher.
      log.line('The apps are running again, after an update of the launcher.');
    }
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    const taken = code === 'EADDRINUSE';
    // A launcher that just got the port needs a moment before it takes commands.
    for (let tries = 0; taken && tries < 10; tries++) {
      const address = await commands.send('open');
      if (address) {
        await tell(started(address));
        process.exit();
      }
      await wait(100);
    }
    await tell(taken ? `Another program uses port ${port}, which the apps need. Stop it, and run this again.` : `The apps cannot start: ${message}`, true);
    process.exit(1);
  }
}
