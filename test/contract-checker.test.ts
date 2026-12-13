import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ContractChecker } from '../src/contract-checker.ts';
import { Fixtures } from './fixtures.ts';

test('accepts a compliant app and leaves it unchanged', async (t) => {
  const fixtures = new Fixtures(t);
  const { packageDir } = await fixtures.installed();
  const before = readFileSync(join(packageDir, 'package.json'), 'utf8');
  const verdict = await new ContractChecker(fixtures.contractDir).check(packageDir);
  assert.deepEqual(verdict, { app: true, problems: [], entry: join(packageDir, 'src', 'app.ts') });
  assert.equal(readFileSync(join(packageDir, 'package.json'), 'utf8'), before);
});

test('ignores packages that do not claim to be an app', async (t) => {
  const fixtures = new Fixtures(t);
  const dir = fixtures.dir({ 'package.json': '{"name":"lib","version":"1.0.0","exports":{".":"./index.js"}}' });
  const checker = new ContractChecker(fixtures.contractDir);
  assert.equal((await checker.check(dir)).app, false);
  assert.equal((await checker.check(fixtures.contractDir)).app, false);
});

test('rejects apps that break the contract', async (t) => {
  const fixtures = new Fixtures(t);
  const checker = new ContractChecker(fixtures.contractDir);
  const cases: [RegExp, (dir: string) => void][] = [
    [/published without config\/cf-infra\.json/, (dir) => rmSync(join(dir, 'config'), { recursive: true })],
    [/no class in src\/ implements Bootstrap/, (dir) => rmSync(join(dir, 'src'), { recursive: true })],
    [/logger\.ts was changed/, (dir) => fixtures.write(dir, { 'config/logger.ts': 'export interface Logger {}' })],
    [/"exports" in package\.json does not match/, (dir) => fixtures.manifest(dir, (manifest) => { manifest.exports['./bootstrap'] = './src/greet.ts'; })],
    [/"bin"/, (dir) => fixtures.manifest(dir, (manifest) => { manifest.bin = './src/app.ts'; })],
  ];
  for (const [expected, change] of cases) {
    const { packageDir } = await fixtures.installed();
    change(packageDir);
    const { app, problems, entry } = await checker.check(packageDir);
    assert.equal(app, true);
    assert.equal(entry, undefined);
    assert.match(problems.join('\n'), expected);
  }
});
