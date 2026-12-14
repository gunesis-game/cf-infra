import { setTimeout as wait } from 'node:timers/promises';
import { AppFolders } from './app-folders.ts';
import { AppProcess } from './app-process.ts';
import { AppRunner } from './app-runner.ts';
import { Browser } from './browser.ts';
import { BrowserKeys } from './browser-keys.ts';
import { ComputerKey } from './computer-key.ts';
import { HomeFolder } from './home-folder.ts';
import { Launcher } from './launcher.ts';
import { LauncherCommands } from './launcher-commands.ts';
import { LocalServer } from './local-server.ts';
import { LogFile } from './log-file.ts';
import { PageFiles } from './page-files.ts';
import { RelayConnection } from './relay-connection.ts';
import { RelayLinks } from './relay-links.ts';
import { RelayReceiver } from './relay-receiver.ts';
import type { Settings } from './settings.ts';
import { SignIn } from './sign-in.ts';
import { StartPage } from './start-page.ts';
import { Starter } from './starter.ts';
import { join, resolve } from 'node:path';
import type { LauncherBackend } from './launcher-backend.ts';

/** Foreground commands and background server for the native launcher. */
export class LauncherRuntime {
  readonly #home: HomeFolder;
  readonly #settings: Settings;

  constructor(home: HomeFolder, settings: Settings) {
    this.#home = home;
    this.#settings = settings;
  }

  async run(connect: (folders: AppFolders, log: LogFile) => LauncherBackend): Promise<void> {
    const home = this.#home;
    const commands = new LauncherCommands(home);
    const file = resolve(process.argv[1]);
    const options = process.argv.slice(2);
    if (options.includes('--stop')) {
      await commands.send('stop');
      return;
    }
    if (!options.includes('--background')) {
      const { text, failed } = await new Starter(file).start();
      console.log(text);
      process.exitCode = failed ? 1 : 0;
      return;
    }
    const codeDir = resolve(import.meta.dirname, '..');
    const { page, port } = this.#settings;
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
    const keys = new BrowserKeys();
    const files = new PageFiles(page, signIn);
    const backend = connect(new AppFolders(home), log);
    const server = new LocalServer(port, keys, signIn, new StartPage(), log, backend.registrySignIn);
    const key = new ComputerKey(home);
    const connection = new RelayConnection(new RelayLinks(page, signIn), (nonce) => key.prove(nonce), (question, body) => receiver.answer(question, body), log);
    const runner = new AppRunner((app, after) => new AppProcess(app, codeDir, join(import.meta.dirname, 'run-app.mjs'), new LogFile(home.in('logs', `${app.name}.log`)), connection, after));
    const receiver = new RelayReceiver(connection, runner, files);
    const launcher = new Launcher(signIn, files, backend, runner, receiver, key, () => {
      runner.stop();
      connection.close();
      end();
      process.exit();
    }, log);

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
      launcher.update();
      setInterval(() => launcher.update(), 24 * 60 * 60 * 1000);
      const address = server.entry();
      open(address);
      await tell(started(address));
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
}
