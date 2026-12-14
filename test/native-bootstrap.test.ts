import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { NativeBootstrap } from '../src/native-bootstrap.ts';
test('native bootstrap embeds the same trusted archive and its digest on both platforms', async () => {
  const bytes = Buffer.from([1, 2, 0, 255]);
  const scripts = await new NativeBootstrap(join(import.meta.dirname, '../src/bootstrap')).build(bytes, '0.1.0');
  for (const script of Object.values(scripts)) {
    assert.ok(script.includes(bytes.toString('base64')));
    assert.ok(script.includes(createHash('sha256').update(bytes).digest('hex')));
    assert.doesNotMatch(script, /@@\w+@@/);
  }
  await assert.rejects(new NativeBootstrap('').build(Buffer.alloc(0), '0.1.0'), /size/);
});
