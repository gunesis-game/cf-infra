/** Entry point of the launcher. It only creates the classes and connects them. */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { AppFolders } from './app-folders.ts';
import { AppProcess } from './app-process.ts';
import { AppPrograms } from './app-programs.ts';
import { AppRunner } from './app-runner.ts';
import { Browser } from './browser.ts';
import { BrowserKeys } from './browser-keys.ts';
import { DriveConsent } from './drive-consent.ts';
import { FileCopier } from './file-copier.ts';
import { FileOffers } from './file-offers.ts';
import { FolderPaths } from './folder-paths.ts';
import { HomeFolder } from './home-folder.ts';
import { Installer } from './installer.ts';
import { Launcher } from './launcher.ts';
import { LauncherCommands } from './launcher-commands.ts';
import { LocalServer } from './local-server.ts';
import { LogFile } from './log-file.ts';
import { PageFiles } from './page-files.ts';
import { Question } from './question.ts';
import { RelayConnection } from './relay-connection.ts';
import { RemoteFiles } from './remote-files.ts';
import type { Settings } from './settings.ts';
import { SharedFiles } from './shared-files.ts';
import { SignIn } from './sign-in.ts';
import { StartPage } from './start-page.ts';
import { Starter } from './starter.ts';
import { Subscribers } from './subscribers.ts';
import { UserFilesConnection } from './user-files-connection.ts';

const file = process.argv[1];
const options = process.argv.slice(2);
// From the bootstrap script. Resolved like `codeDir`, because Windows can have two names for one folder.
const home = new HomeFolder(realpathSync.native(process.env.CF_INFRA_HOME!));
const commands = new LauncherCommands(home);

if (options.includes('--stop')) {
  const busy = await commands.send('stop');
  if (busy) {
    if (await new Question(process.stdin, process.stdout).ask(`Still working: ${busy}. If you stop now, that ends after a moment. Stop anyway?`)) {
      await commands.send('stop-anyway');
    } else {
      console.log('Nothing was stopped.');
      process.exitCode = 1;
    }
  }
} else if (!options.includes('--background')) {
  const { text, failed } = await new Starter(file).start();
  console.log(text);
  process.exitCode = failed ? 1 : 0;
} else {
  const codeDir = realpathSync.native(resolve(import.meta.dirname, '..'));
  const { page, port, gracePeriod, stun }: Settings = JSON.parse(readFileSync(join(codeDir, 'settings.json'), 'utf8'));
  const itself = JSON.parse(readFileSync(join(codeDir, 'package.json'), 'utf8'));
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
  const files = new PageFiles(page, signIn);
  // Only the WebSocket of Node.js takes headers. The sealed copy of Google Drive goes with the connection, for the relay.
  const socket = (token: string, user: string): WebSocket => {
    const sealed = drive.copy(user);
    const headers = { authorization: `Bearer ${token}`, ...(sealed === undefined ? {} : { 'x-drive': sealed }) };
    return new WebSocket(`${page.replace(/^http/, 'ws')}/relay`, { headers } as unknown as string[]);
  };
  const relay = new RelayConnection(socket, signIn, log);
  const drive = new DriveConsent(home, relay, signIn);
  const server = new LocalServer(port, keys, signIn, drive, new StartPage(), gracePeriod, log);
  const userFiles = new UserFilesConnection(relay);
  const [offers, copier] = [new FileOffers(() => remote.offered()), new FileCopier()];
  const remote = new RemoteFiles(relay, offers, stun, codeDir, log);
  const programs = new AppPrograms();
  const runner = new AppRunner((app, events, after) => {
    const appLog = new LogFile(home.in('logs', `${app.name}.log`));
    const share = (): SharedFiles => new SharedFiles(app.folder, new FolderPaths(Object.values(app.folders)), home.in('incoming'), offers, copier, remote, appLog);
    return new AppProcess(app, codeDir, join(codeDir, 'launcher/run-app.mjs'), appLog, relay, userFiles, share, signIn, gracePeriod, app.wiring.childProcesses && programs.of(app), { ...events, started: () => subscribers.add(app) }, after);
  }, () => subscribers.update());
  const subscribers = new Subscribers(relay, runner, log);
  const launcher = new Launcher(
    signIn,
    files,
    new Installer(home, signIn, page, log),
    new AppFolders(home),
    runner,
    subscribers,
    async (folder) => {
      // The apps can still use the relay while they stop.
      await runner.stop();
      relay.close();
      end();
      const node = join(folder, 'node_modules/.bin', process.platform === 'win32' ? 'node.exe' : 'node');
      const start = join(folder, 'node_modules', itself.name, 'launcher/start.mjs');
      spawn(existsSync(node) ? node : process.execPath, ['--disable-sigusr1', '--disable-warning=ExperimentalWarning', start, '--background', '--restarted'], {
        detached: true,
        // Other users of the computer can see the options of a program, but not its environment.
        env: { ...process.env, CF_INFRA_BROWSER_KEYS: keys.handOver() },
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
      process.exit();
    },
    options.includes('--restarted'),
    async () => {
      await runner.stop();
      relay.close();
      end();
      process.exit();
    },
    log,
    itself,
    relative(home.in('projects'), codeDir).split(sep)[0],
  );

  const command = (name: string): string => {
    // The names of the apps that are working, if the user has to be asked first.
    const busy = name === 'stop' ? [...runner.processes].filter(([, process]) => process.busy).map(([app]) => app).join(', ') : '';
    if (busy !== '') return busy;
    if (name === 'stop' || name === 'stop-anyway') setImmediate(() => launcher.stop());
    if (name !== 'open') return '';
    const address = server.entry();
    open(address);
    return address;
  };
  try {
    // Only one program can have the port, so only one launcher runs.
    await server.listen(launcher);
    await commands.receive(command);
    // Copies that were not done when an earlier launcher ended suddenly.
    home.keepOnly('incoming', []);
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
