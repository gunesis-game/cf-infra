import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { HomeFolder } from '../../src/launcher/home-folder.ts';
import { NodeInstaller } from '../../src/launcher/node-installer.ts';
import { Fixtures } from '../fixtures.ts';

test('installs a release next to the old one, if its hash is right', async (t) => {
  const fixtures = new Fixtures(t);
  const windows = process.platform === 'win32';
  const system = `${windows ? 'win' : process.platform}-${process.arch}`;
  const version = '99.1.2';
  const source = fixtures.dir({ [`node-v${version}-${system}/bin/node`]: 'the program' });
  const content = windows ? Buffer.from('the program') : execFileSync('tar', ['-czf', '-', '-C', source, `node-v${version}-${system}`]);
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url!);
    response.end(content);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const home = new HomeFolder(fixtures.dir({ 'node/current': '1.0.0', 'node/1.0.0/node': '' }));
  const installer = new NodeInstaller(home, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const release = { version, sha256: { [system]: createHash('sha256').update(content).digest('hex') } };

  await assert.rejects(installer.install({ version, sha256: { [system]: '0'.repeat(64) } }), /is damaged/);
  await assert.rejects(installer.install({ version, sha256: {} }), /there is no Node\.js for/);
  await assert.rejects(installer.install({ version: '../evil', sha256: {} }), /is not a version/);
  assert.deepEqual(readdirSync(home.in('node')).sort(), ['1.0.0', 'current']);
  assert.equal(home.read(join('node', 'current')), '1.0.0');

  const program = await installer.install(release);
  assert.equal(readFileSync(program, 'utf8'), 'the program');
  assert.equal(home.read(join('node', 'current')), version);
  assert.equal(paths.at(-1), windows ? `/dist/v${version}/${system}/node.exe` : `/dist/v${version}/node-v${version}-${system}.tar.gz`);
  const { length } = paths;
  assert.equal(await installer.install(release), program);
  assert.equal(paths.length, length);
  installer.clean(release);
  assert.ok(!existsSync(home.in('node', '1.0.0')));
  assert.ok(existsSync(program));
});
