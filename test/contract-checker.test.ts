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
    app: true, problems: [], compliant: { pathUrl: new URL('https://app.invalid/notes/'), entry: join(packageDir, 'src', 'app.ts'), takes: ['Mount'], stateful: [], stateStore: undefined },
  });
});

test('names the interfaces that describe the data of an app', async (t) => {
  const { packageDir } = await new Fixtures(t).installedStateful();
  const { compliant } = await checker.check(packageDir);
  assert.deepEqual([compliant?.takes, compliant?.stateful], [['Greetings'], [{ name: 'Greetings', fields: [{ name: 'text', type: 'string', list: false, optional: false }] }]]);
});

test('recognises the state store', async (t) => {
  const { packageDir } = await new Fixtures(t).installedStore();
  const { compliant } = await checker.check(packageDir);
  assert.deepEqual([compliant?.entry, compliant?.stateStore], [join(packageDir, 'src', 'app.ts'), { entry: join(packageDir, 'src', 'file-store.ts'), takes: ['StateFolders'] }]);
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
