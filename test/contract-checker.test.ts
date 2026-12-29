import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { ContractChecker } from '../src/contract-checker.ts';
import { Fixtures } from './fixtures.ts';

// The rules themselves are tested in cf-infra-app.
const checker = new ContractChecker(check, wiring);

test('gives what is needed to build a compliant app', async (t) => {
  const { packageDir } = await new Fixtures(t).installed();
  assert.deepEqual(await checker.check(packageDir), {
    app: true, problems: [], compliant: { pathUrl: new URL('https://app.invalid/notes/'), entry: join(packageDir, 'src', 'app.ts'), wiring: { takes: ['Mount'], producers: [], folders: [], userFiles: [], fileShares: [] } },
  });
});

test('names the channels that an app sends to and is on, its folders, its files of the user and its file shares', async (t) => {
  const fixtures = new Fixtures(t);
  const wired = async (files: Record<string, string>) => (await checker.check((await fixtures.installed(undefined, undefined, files)).packageDir)).compliant?.wiring;
  assert.deepEqual(await wired(fixtures.sender), { takes: ['Greetings'], producers: [{ name: 'Greetings', channel: 'greetings' }], folders: [], userFiles: [], fileShares: [] });
  assert.deepEqual(await wired(fixtures.subscriber), {
    takes: ['Incoming', 'Data', 'Backup'], channel: { kind: 'hub', name: 'greetings' }, producers: [], consumer: 'Incoming', folders: ['Backup', 'Data'], userFiles: [], fileShares: [],
  });
  const journal = {
    'src/app.ts': "import type { Bootstrap } from '../config/bootstrap.ts';\nimport type { Journal } from './journal.ts';\n\nexport class App implements Bootstrap {\n  constructor(journal: Journal) {}\n  async handle(): Promise<Response> { return new Response(); }\n}\n",
    'src/journal.ts': "import type { UserFiles } from '../config/user-files.ts';\n\nexport interface Journal extends UserFiles {}\n",
  };
  assert.deepEqual(await wired(journal), { takes: ['Journal'], producers: [], folders: [], userFiles: ['Journal'], fileShares: [] });
  const sharing = {
    'src/app.ts': "import type { Bootstrap } from '../config/bootstrap.ts';\nimport type { Data } from './data.ts';\nimport type { Files } from './files.ts';\n\nexport class App implements Bootstrap {\n  constructor(files: Files, data: Data) {}\n  async handle(): Promise<Response> { return new Response(); }\n}\n",
    'src/data.ts': fixtures.subscriber['src/data.ts'],
    'src/files.ts': "import type { FileShare } from '../config/file-share.ts';\n\nexport interface Files extends FileShare {}\n",
  };
  assert.deepEqual(await wired(sharing), { takes: ['Files', 'Data'], producers: [], folders: ['Data'], userFiles: [], fileShares: ['Files'] });
  const building = {
    'package.json': JSON.stringify({ name: '@gunesis-game/demo', version: '1.0.0', cfInfra: fixtures.declaration, dependencies: { '@gunesis-game/lib': '1.0.0' } }),
    'src/app.ts': "import type { Bootstrap } from '../config/bootstrap.ts';\nimport type { Data } from './data.ts';\nimport type { Programs } from './programs.ts';\n\nexport class App implements Bootstrap {\n  constructor(programs: Programs, data: Data) {}\n  async handle(): Promise<Response> { return new Response(); }\n}\n",
    'src/data.ts': fixtures.subscriber['src/data.ts'],
    'src/programs.ts': "import type { ChildProcesses } from '../config/child-processes.ts';\n\nexport interface Programs extends ChildProcesses<'package:@gunesis-game/lib/bin/' | 'folder:Data/*/a.exe'> {}\n",
  };
  assert.deepEqual(await wired(building), {
    takes: ['Programs', 'Data'], producers: [], folders: ['Data'], userFiles: [], fileShares: [],
    childProcesses: { name: 'Programs', programs: [{ from: 'package', name: '@gunesis-game/lib', path: 'bin/' }, { from: 'folder', name: 'Data', path: '*/a.exe' }] },
  });
});

test('passes on the problems of an app that does not comply', async (t) => {
  const fixtures = new Fixtures(t);
  const { packageDir } = await fixtures.installed();
  fixtures.manifest(packageDir, (manifest) => { manifest.bin = './src/app.ts'; });
  const verdict = await checker.check(packageDir);
  assert.deepEqual(verdict, { app: true, problems: check(packageDir) });
  assert.notEqual(verdict.problems.length, 0);
});

test('ignores packages that are not configured as an app', async (t) => {
  const dir = new Fixtures(t).dir({ 'package.json': '{"name":"lib","version":"1.0.0"}' });
  assert.deepEqual(await checker.check(dir), { app: false, problems: [] });
});
