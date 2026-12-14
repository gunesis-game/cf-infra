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
    app: true, problems: [], compliant: { pathUrl: new URL('https://app.invalid/notes/'), entry: join(packageDir, 'src', 'app.ts'), wiring: { takes: ['Mount'], producers: [], folders: [] } },
  });
});

test('names the channels that an app sends to and is on, and its folders', async (t) => {
  const fixtures = new Fixtures(t);
  const wired = async (files: Record<string, string>) => (await checker.check((await fixtures.installed(undefined, undefined, files)).packageDir)).compliant?.wiring;
  assert.deepEqual(await wired(fixtures.sender), { takes: ['Greetings'], producers: [{ name: 'Greetings', channel: 'greetings' }], folders: [] });
  assert.deepEqual(await wired(fixtures.subscriber), {
    takes: ['Incoming', 'Data', 'Backup'], channel: { kind: 'hub', name: 'greetings' }, producers: [], consumer: 'Incoming', folders: ['Backup', 'Data'],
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
