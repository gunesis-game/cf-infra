import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { SupportingLibraries } from '../src/supporting-libraries.ts';

const release = { name: '@gunesis-game/lib', version: '1.2.3', integrity: 'sha512-' + createHash('sha512').update('lib').digest('base64') };
const app = { name: '@gunesis-game/app', version: '1.0.0', integrity: release.integrity };
const graph = [{ dependencies: { [app.name]: { version: app.version, dependencies: { external: { version: '1.0.0', dependencies: { alias: { name: release.name, version: release.version } } } } } } }];

test('selects only required approved exact supporting versions, including transitive aliases', () => {
  const unused = { ...release, version: '2.0.0' };
  assert.deepEqual(new SupportingLibraries([release, unused]).select([graph, graph], [app]), [release]);
});
test('rejects a missing approval or a different version', () => {
  assert.throws(() => new SupportingLibraries([]).select([graph], [app]), /Unapproved supporting library/);
  assert.throws(() => new SupportingLibraries([{ ...release, version: '2.0.0' }]).select([graph], [app]), /Unapproved supporting library/);
});
test('rejects malformed graph and duplicate approvals', () => {
  assert.throws(() => new SupportingLibraries([]).select([{}], []), /Expected one pnpm project/);
  assert.throws(() => new SupportingLibraries([release, release]), /Duplicate/);
});

test('includes approved platform-specific dependencies omitted by the installed graph', () => {
  const resolution = (r: typeof app) => "  '" + r.name + '@' + r.version + "':\n    resolution: {integrity: " + r.integrity + ", tarball: https://npm.pkg.github.com/download/release}\n";
  const lock = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      '${app.name}':
        specifier: ${app.version}
        version: ${app.version}
packages:
${resolution(app)}${resolution(release)}
snapshots:
  '${app.name}@${app.version}':
    optionalDependencies:
      '${release.name}': ${release.version}
  '${release.name}@${release.version}': {}
`;
  const locks = new Map([[app.name, lock]]);
  assert.deepEqual(new SupportingLibraries([release]).select([[{}]], [app], locks), [release]);
  assert.throws(() => new SupportingLibraries([]).select([[{}]], [app], locks), /Unapproved/);
  assert.throws(() => new SupportingLibraries([{ ...release, integrity: 'sha512-' + 'B'.repeat(86) + '==' }]).select([[{}]], [app], locks), /mismatched/);
});
