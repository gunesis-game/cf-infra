import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeployedMount } from '../src/launcher/app/deployed-mount.ts';

const create = () => new DeployedMount('https://demo.test/notes/') as any;

for (const [name, change] of Object.entries<(mount: any) => unknown>({
  'assigning pathUrl': (mount) => { mount.pathUrl = new URL('https://other.test/'); },
  'adding a property': (mount) => { mount.extra = 1; },
  'replacing pathUrl': (mount) => Object.defineProperty(mount, 'pathUrl', { value: new URL('https://other.test/') }),
  'deleting pathUrl': (mount) => { delete mount.pathUrl; },
  'changing the prototype': (mount) => Object.setPrototypeOf(mount, {}),
})) {
  test(`${name} throws and changes nothing`, () => {
    const mount = create();
    assert.throws(() => change(mount), TypeError);
    assert.deepEqual([mount.pathUrl.href, Object.keys(mount)], ['https://demo.test/notes/', ['pathUrl']]);
  });
}

test('modifying a URL that was read does not change the mount', () => {
  const mount = create();
  assert.ok(mount.pathUrl instanceof URL);
  assert.notEqual(mount.pathUrl, mount.pathUrl);
  const url = mount.pathUrl;
  url.host = 'other.test';
  url.pathname = '/other/';
  url.searchParams.set('a', '1');
  assert.equal(mount.pathUrl.href, 'https://demo.test/notes/');
});
