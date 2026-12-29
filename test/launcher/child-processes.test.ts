import assert from 'node:assert/strict';
import { fork, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, globSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ListedApp } from '../../src/launcher/listed-app.ts';
import { ProgramWatch } from '../../src/launcher/program-watch.ts';
import { Computer } from './computer.ts';

const windows = process.platform === 'win32';
const skip = !windows && 'only works on Windows';
const system = join(process.env.SystemRoot ?? '', 'System32');
/** A program from the Microsoft Store without a window, which most computers with Windows have. */
const winget = join(process.env.LOCALAPPDATA ?? '', 'Microsoft/WindowsApps/winget.exe');
type Start = { does: 'start' | 'run' | 'tell' | 'copy' | 'crash' | 'version'; program?: string; args?: string[]; text?: string };
type Result = { version?: string; pid?: number; status?: number | null; output?: string; error?: string };

/** An app that starts what it is told. `shell.exe` is the command prompt under another name, which runs until its input ends. */
const builder = (computer: Computer, version: string, asks = true): Promise<ListedApp> => computer.app(undefined, 'demo', {
  'package.json': JSON.stringify({ name: '@gunesis-game/demo', version: '1.0.0', cfInfra: computer.fixtures.declaration, dependencies: { '@gunesis-game/lib': '1.0.0' } }),
  '../lib/bin/shell.exe': windows ? readFileSync(join(system, 'cmd.exe')) : '',
  '../lib/other/hostname.exe': windows ? readFileSync(join(system, 'hostname.exe')) : '',
  '../lib/other/ping.exe': windows ? readFileSync(join(system, 'PING.EXE')) : '',
  'src/builds.ts': "import type { Folder } from '../config/folder.ts';\n\nexport interface Builds extends Folder {}\n",
  ...(asks && { 'src/programs.ts': "import type { ChildProcesses } from '../config/child-processes.ts';\n\nexport interface Programs extends ChildProcesses<'package:@gunesis-game/lib/bin/shell.exe' | 'folder:Builds/*/hostname.exe'> {}\n" }),
  'src/app.ts': `import type { Bootstrap } from '../config/bootstrap.ts';
import type { Context } from '../config/context.ts';
import type { StopContext } from '../config/stop-context.ts';
import type { Builds } from './builds.ts';
${asks ? "import type { Programs } from './programs.ts';" : ''}
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export class App implements Bootstrap {
  readonly #builds: Builds;
  #last: any;

  constructor(${asks ? 'programs: Programs, ' : ''}builds: Builds) {
    this.#builds = builds;
  }

  async handle({ request }: Context): Promise<Response> {
    const { does, program = '', args = [], text } = await request.json();
    const lib = join(dirname(fileURLToPath(import.meta.url)), '../../lib');
    const path = program.replace('lib:', lib + '/').replace('builds:', this.#builds.path + '/');
    try {
      if (does === 'crash') process.exit(3);
      if (does === 'copy') {
        mkdirSync(dirname(path), { recursive: true });
        copyFileSync(join(lib, 'other', text), path);
      }
      if (does === 'run') {
        const { status, stdout, error } = spawnSync(path, args, { encoding: 'utf8', windowsHide: true });
        return Response.json({ status, output: stdout, error: error?.message });
      }
      if (does === 'start') {
        this.#last = spawn(path, args, { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
        this.#last.on('error', () => {});
        return Response.json({ pid: this.#last.pid });
      }
      if (does === 'tell') this.#last.stdin.write(text.replace('builds:', this.#builds.path + '/').replaceAll('/', '\\\\'));
      return Response.json({ version: '${version}' });
    } catch (error) {
      return Response.json({ error: (error as Error).message });
    }
  }

  async beforeStop(context: StopContext): Promise<void> {
    appendFileSync(join(this.#builds.path, 'stops.txt'), '${version}\\n');
    // The shell ends when its input does.
    if ('${version}' !== 'careless') this.#last?.stdin.end();
  }
}
`,
});

/** The computer with this app open, and what the tests do with it. */
const prepare = async (t: TestContext, version = 'one') => {
  const computer = await Computer.start(t);
  await computer.publish([await builder(computer, version)]);
  await computer.open();
  await computer.enter();
  const own = { 'sec-fetch-site': 'same-origin' };
  const read = (...path: string[]): string => existsSync(join(computer.home, ...path)) ? readFileSync(join(computer.home, ...path), 'utf8') : '';
  return {
    computer,
    ask: async (request: Start): Promise<Result> => {
      const { text } = await computer.browser.send(computer.url('/notes/'), { method: 'POST', headers: { ...own, 'content-type': 'application/json' }, body: JSON.stringify(request) });
      return text.startsWith('{') ? JSON.parse(text) : { error: text };
    },
    press: async (path: string): Promise<string> => (await computer.browser.send(computer.local(path), { method: 'POST', headers: own })).text,
    page: async (): Promise<string> => (await computer.browser.open(computer.local('/'))).text,
    log: (): string => read('logs', 'demo.log'),
    stops: (): string[] => readStops(computer).trim().split(/\s+/).filter(Boolean),
  };
};

/** One line for each `beforeStop`, from the folder of the app, whatever its name is. */
const readStops = ({ home }: Computer): string => globSync('folders/demo/*/stops.txt', { cwd: home }).map((file) => readFileSync(join(home, file), 'utf8')).join('');

const running = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const until = async (what: string, check: () => boolean | Promise<boolean>): Promise<void> => {
  for (let tries = 0; !(await check()); tries++) {
    if (tries > 100) throw new Error(`this did not happen: ${what}`);
    await wait(100);
  }
};

test('an app starts the programs that it names, and stops when anything else starts', { skip }, async (t) => {
  const { computer, ask, log, stops } = await prepare(t);

  // From a package, and one that the app made itself.
  const ran = await ask({ does: 'run', program: 'lib:bin/shell.exe', args: ['/d', '/c', 'echo hello& exit 4'] });
  assert.deepEqual([ran.status, ran.output?.trim(), ran.error], [4, 'hello', undefined]);
  await ask({ does: 'copy', program: 'builds:first/hostname.exe', text: 'hostname.exe' });
  const made = await ask({ does: 'run', program: 'builds:first/hostname.exe' });
  assert.equal(made.status, 0);
  assert.notEqual(made.output?.trim(), '');
  assert.doesNotMatch(log(), /did not name/);
  assert.deepEqual(stops(), []);

  // The same name in another place. The app gets beforeStop, and works again with the next request.
  await ask({ does: 'run', program: 'lib:other/hostname.exe' });
  await until('the app stops', () => stops().length === 1);
  assert.match(log(), /demo stops, because this program was started and its author did not name it\. The program was ended: .*\\lib\\other\\hostname\.exe/);
  assert.equal((await ask({ does: 'version' })).version, 'one');

  // One that a named program starts, while the shell runs.
  const { pid } = await ask({ does: 'start', program: 'lib:bin/shell.exe', args: ['/d', '/q'] });
  await ask({ does: 'tell', text: `${join(system, 'PING.EXE')} -n 60 127.0.0.1\r\n` });
  await until('the app stops again', () => stops().length === 2);
  await until('the shell ends', () => !running(pid!));
  assert.match(log(), /The program was ended: .*\\System32\\PING\.EXE/i);
  assert.equal((await ask({ does: 'version' })).version, 'one');

  // An app that does not ask still cannot start any.
  await computer.publish([await builder(computer, 'plain', false)]);
  await computer.update();
  assert.equal((await ask({ does: 'version' })).version, 'plain');
  assert.match((await ask({ does: 'run', program: 'lib:bin/shell.exe', args: ['/d', '/c', 'exit'] })).error!, /access to this API has been restricted/i);
});

test('a program from the Microsoft Store is ended too, but never one of the user', { skip }, async (t) => {
  if (spawnSync(winget, ['--version'], { windowsHide: true }).status !== 0) return t.skip('this computer has no winget, which comes from the Microsoft Store');
  const { computer, ask, log, stops } = await prepare(t);
  const ended = (): number => log().match(/The program was ended: .*\\WindowsApps\\.*\\winget\.exe/gi)?.length ?? 0;
  assert.equal((await ask({ does: 'version' })).version, 'one');

  // The user has one that works for a second or more.
  const file = join(computer.home, 'large.bin');
  writeFileSync(file, '');
  truncateSync(file, 2 ** 31);
  const own = spawn(winget, ['hash', file], { stdio: 'ignore', windowsHide: true });
  const finished = once(own, 'exit');
  await wait(200);

  await ask({ does: 'start', program: winget, args: ['hash', file] });
  await until('the app stops', () => stops().length === 1);
  assert.equal(ended(), 1);
  assert.equal(own.exitCode, null, 'the one of the user has to run longer than this');

  // One that a named program starts.
  assert.equal((await ask({ does: 'version' })).version, 'one');
  await ask({ does: 'start', program: 'lib:bin/shell.exe', args: ['/d', '/q'] });
  await ask({ does: 'tell', text: `"${winget}" --info\r\n` });
  await until('the app stops again', () => stops().length === 2);
  assert.equal(ended(), 2);
  assert.deepEqual(await finished, [0, null]);
});

test('an update waits for the programs of an app, and only the newest one follows', { skip }, async (t) => {
  const { computer, ask, page, stops } = await prepare(t);
  const { pid } = await ask({ does: 'start', program: 'lib:bin/shell.exe', args: ['/d', '/q'] });
  await until('the page shows it', async () => /demo<\/a> <small>1\.0\.1 · working<\/small>/.test(await page()));
  for (const version of ['two', 'three']) {
    await computer.publish([await builder(computer, version)]);
    assert.match(await computer.update(), /1\.0\.1 · working, and is updated when it is done/);
  }
  // Longer than the grace period of the tests.
  await wait(4000);
  assert.ok(running(pid!));
  assert.equal((await ask({ does: 'version' })).version, 'one');
  assert.deepEqual(stops(), []);
  await ask({ does: 'tell', text: 'exit\r\n' });
  await until('the newest version runs', async () => (await ask({ does: 'version' })).version === 'three');
  assert.deepEqual(stops(), ['one']);
  assert.match(await page(), /1\.0\.3<\/small>/);

  // An app that is not on the page any more.
  await ask({ does: 'start', program: 'lib:bin/shell.exe', args: ['/d', '/q'] });
  await until('it is working', async () => /· working/.test(await page()));
  await computer.publish([]);
  assert.match(await computer.update(), /working, and is removed when it is done/);
  await ask({ does: 'tell', text: 'exit\r\n' });
  await until('it is gone', async () => /There are no apps yet/.test(await page()));
});

test('asks before it stops an app that is working, and leaves nothing behind', { skip }, async (t) => {
  const { computer, ask, press, page, log } = await prepare(t, 'careless');
  const start = async (): Promise<number> => {
    const { pid } = await ask({ does: 'start', program: 'lib:bin/shell.exe', args: ['/d', '/q'] });
    // The shell starts another one, which does not end with its input.
    await ask({ does: 'copy', program: 'builds:ping/hostname.exe', text: 'ping.exe' });
    await ask({ does: 'tell', text: '"builds:ping/hostname.exe" -n 100 127.0.0.1\r\n' });
    await until('it is working', async () => /· working/.test(await page()));
    await wait(500);
    return pid!;
  };

  // A crash ends what is left, although the programs have the output of the app.
  const crashed = await start();
  await ask({ does: 'crash' });
  await until('the shell is ended', () => !running(crashed));
  assert.match(log(), /demo left this program running when it ended, so it was ended too: .*\\ping\\hostname\.exe/);
  assert.equal((await ask({ does: 'version' })).version, 'careless');

  const pid = await start();
  for (const path of ['/stop', '/restart']) {
    const question = await press(path);
    assert.match(question, /This app is still working:<\/p>\n<ul><li>demo<\/li><\/ul>/);
    assert.match(question, /at most 3 seconds to finish/);
    assert.ok(question.includes(`action="${path}?anyway"`));
  }
  const refused = await computer.answer('n\n', '--stop');
  assert.ok(refused.failed);
  assert.match(refused.text, /Still working: demo\..*\[y\/N\] Nothing was stopped\./);
  assert.ok(running(pid));
  assert.equal((await ask({ does: 'version' })).version, 'careless');

  assert.match(await press('/stop?anyway'), /The apps are stopped/);
  await until('the shell is ended', () => !running(pid));
  await computer.stop();

  // Where nobody can be asked, it goes on. This time the app has a program that ends with its input.
  await computer.open();
  await computer.enter();
  const last = await start();
  assert.equal((await computer.run('--stop')).failed, false);
  await until('the shell is ended', () => !running(last));
});

test('nothing runs on when the process that watches ends, or cannot watch', { skip }, async (t) => {
  const main = join(import.meta.dirname, '../../src/launcher/watch/run-watch.mjs');
  const app = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => app.kill());
  const watch = fork(main, { execArgv: ['--disable-warning=ExperimentalWarning'], windowsHide: true } as Parameters<typeof fork>[2]);
  watch.send({ type: 'start', processId: app.pid!, named: [], system: [] });
  assert.deepEqual((await once(watch, 'message'))[0], { type: 'watching' });
  assert.ok(running(app.pid!));
  // As when the launcher is ended by force.
  watch.disconnect();
  await until('the app is ended', () => !running(app.pid!));

  const failed = new ProgramWatch(main, { type: 'start', processId: 0, named: [], system: [] }, () => {});
  await assert.rejects(failed.watching, /Windows refused OpenProcess/);
  assert.match((await failed.ended)!, /Windows refused OpenProcess/);
});

test('an app that asks for programs does not run where they cannot be watched', { skip: windows && 'only works elsewhere' }, async (t) => {
  const { ask } = await prepare(t);
  assert.match((await ask({ does: 'version' })).error!, /demo starts other programs, and that only works on Windows/);
});
