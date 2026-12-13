/** Entry point of the launcher. It only creates the classes and connects them. */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { AppFolders } from './app-folders.ts';
import { AppInstaller } from './app-installer.ts';
import { AppProcess } from './app-process.ts';
import { AppRunner } from './app-runner.ts';
import { Browser } from './browser.ts';
import { BrowserKeys } from './browser-keys.ts';
import { HomeFolder } from './home-folder.ts';
import { HostConnection } from './host-connection.ts';
import { HostKey } from './host-key.ts';
import { Launcher } from './launcher.ts';
import { LauncherCommands } from './launcher-commands.ts';
import { LocalServer } from './local-server.ts';
import { LogFile } from './log-file.ts';
import { NodeInstaller } from './node-installer.ts';
import { PageFiles } from './page-files.ts';
import { RelayHost } from './relay-host.ts';
import { RelayLinks } from './relay-links.ts';
import type { Settings } from './settings.ts';
import { SignIn } from './sign-in.ts';
import { StartPage } from './start-page.ts';
import { Starter } from './starter.ts';
import { StateClient } from './state-client.ts';

const file = resolve(process.argv[1]);
const options = process.argv.slice(2);
const home = new HomeFolder(dirname(file));
const commands = new LauncherCommands(home);
const key = new HostKey(home);

if (options.includes('--stop')) {
  await commands.send('stop');
} else if (!options.includes('--background')) {
  if (options.includes('--relay-host')) {
    key.create();
    console.log(`This computer is the host of the relay, which recognises it by this key. It is not a secret: HOST_KEY=${key.public()}`);
    // For a launcher that runs already.
    await commands.send('update');
  }
  const { text, failed } = await new Starter(file).start();
  console.log(text);
  process.exitCode = failed ? 1 : 0;
} else {
  // The packed launcher has its modules in one folder, with this file at code/launcher/.
  const codeDir = resolve(import.meta.dirname, '../..');
  const { page, port }: Settings = JSON.parse(readFileSync(join(codeDir, 'settings.json'), 'utf8'));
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
  const server = new LocalServer(port, keys, signIn, new StartPage(), log);
  const files = new PageFiles(page, signIn);
  const links = new RelayLinks(page, signIn);
  const data = new StateClient(links, log);
  const runner = new AppRunner((app, after) => new AppProcess(app, codeDir, join(codeDir, 'run-app.js'), new LogFile(home.in('logs', `${app.name}.log`)), data, after));
  const connection = new HostConnection(links, (nonce) => key.prove(nonce), (question, body) => host.answer(question, body), log);
  const host = new RelayHost(key, connection, runner, files);
  const launcher = new Launcher(
    home,
    signIn,
    files,
    new AppInstaller(home, files, new AppFolders(home)),
    new NodeInstaller(home),
    runner,
    host,
    options.includes('--restarted') ? undefined : (program) => {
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
      connection.stop();
      data.close();
      end();
      process.exit();
    },
    log,
  );

  const command = (name: string): string => {
    if (name === 'stop') setImmediate(() => launcher.stop());
    if (name === 'update') launcher.update();
    if (name !== 'open') return '';
    const address = server.entry();
    open(address);
    return address;
  };
  try {
    // Only one program can have the port, so only one launcher runs.
    await server.listen(launcher);
    await commands.receive(command);
    home.keepOnly('launcher', [basename(codeDir)]);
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
